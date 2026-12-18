-- Revoke persistent access in the same transaction as the mailbox change.
-- An independent transaction would wait on the existing session trigger.
CREATE FUNCTION public.urmail_revoke_inactive_mailbox_access() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
BEGIN
    UPDATE public.users u
        SET credential_version = u.credential_version + 1
        WHERE u.id IN (
            SELECT ap.user_id FROM identity.admin_profiles ap WHERE ap.mailbox_id = NEW.id
            UNION
            SELECT m.user_id FROM public.mailboxes m WHERE m.id = NEW.id AND m.user_id > 0
        );
    DELETE FROM public.sessions
        WHERE user_id IN (
            SELECT ap.user_id FROM identity.admin_profiles ap WHERE ap.mailbox_id = NEW.id
            UNION
            SELECT m.user_id FROM public.mailboxes m WHERE m.id = NEW.id AND m.user_id > 0
        );
    UPDATE identity.api_keys
        SET revoked_at = COALESCE(revoked_at, now())
        WHERE revoked_at IS NULL
          AND created_by_user_id IN (
            SELECT ap.user_id FROM identity.admin_profiles ap WHERE ap.mailbox_id = NEW.id
            UNION
            SELECT m.user_id FROM public.mailboxes m WHERE m.id = NEW.id AND m.user_id > 0
          );
    UPDATE identity.personal_access_tokens
        SET revoked_at = COALESCE(revoked_at, now())
        WHERE mailbox_id = NEW.id AND revoked_at IS NULL;
    UPDATE identity.oauth_tokens
        SET revoked_at = COALESCE(revoked_at, now())
        WHERE revoked_at IS NULL
          AND (
              mailbox_id = NEW.id
              OR account_profile_id IN (
                  SELECT id FROM mailbox.account_profiles WHERE primary_mailbox_id = NEW.id
              )
          );
    UPDATE identity.oauth_authorization_codes
        SET consumed_at = COALESCE(consumed_at, now())
        WHERE consumed_at IS NULL
          AND (
              mailbox_id = NEW.id
              OR account_profile_id IN (
                  SELECT id FROM mailbox.account_profiles WHERE primary_mailbox_id = NEW.id
              )
          );
    UPDATE identity.oauth_device_codes
        SET status = 'expired'
        WHERE status = 'authorized'
          AND (
              mailbox_id = NEW.id
              OR account_profile_id IN (
                  SELECT id FROM mailbox.account_profiles WHERE primary_mailbox_id = NEW.id
              )
          );
    UPDATE public.mailbox_sessions
         SET revoked_at = COALESCE(revoked_at, now()), imap_secret = ''
         WHERE mailbox_id = NEW.id AND revoked_at IS NULL;
    UPDATE public.mailbox_operation_tickets
         SET consumed_at = COALESCE(consumed_at, now())
         WHERE mailbox_id = NEW.id AND consumed_at IS NULL;
    RETURN NEW;
END $$;
ALTER FUNCTION public.urmail_revoke_inactive_mailbox_access() OWNER TO urmail_platform;
REVOKE ALL ON FUNCTION public.urmail_revoke_inactive_mailbox_access() FROM PUBLIC;
CREATE TRIGGER revoke_inactive_mailbox_access
AFTER UPDATE OF status ON public.mailboxes
FOR EACH ROW WHEN (NEW.status IN ('disabled', 'deleted'))
EXECUTE FUNCTION public.urmail_revoke_inactive_mailbox_access();

-- A fresh revision guards against reinstalling an identically named plugin.
ALTER TABLE integration.plugins ADD COLUMN config_revision uuid NOT NULL DEFAULT gen_random_uuid();
CREATE FUNCTION integration.rotate_plugin_config_revision() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
    NEW.config_revision := gen_random_uuid();
    RETURN NEW;
END $$;
CREATE TRIGGER rotate_plugin_config_revision
BEFORE UPDATE OF config_encrypted, version, active_version, manifest, image_digest ON integration.plugins
FOR EACH ROW EXECUTE FUNCTION integration.rotate_plugin_config_revision();
