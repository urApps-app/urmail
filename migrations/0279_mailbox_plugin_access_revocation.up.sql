-- X-043abfa08e: Migration 0187 copied the legacy Telegram mailbox bindings
-- into integration.plugin_account_links (active delegated_scopes) and then
-- dropped trg_mailboxes_revoke_telegram_bindings without a replacement, so
-- migrated plugin links stayed active after the mailbox password changed or
-- the mailbox was disabled (plugin call authorization only checks
-- link/grant revoked_at, never the mailbox's live credential state).
--
-- Restore the revocation semantics for the generic plugin tables: whenever a
-- mailbox's password_hash or status changes, revoke its plugin account links
-- and mailbox plugin grants (mirroring the mailbox_sessions revocation of
-- migration 0042).
CREATE OR REPLACE FUNCTION public.urmail_revoke_mailbox_plugin_access()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, integration AS $$
BEGIN
    IF NEW.password_hash IS DISTINCT FROM OLD.password_hash
       OR NEW.status IS DISTINCT FROM OLD.status THEN
        UPDATE integration.plugin_account_links
        SET revoked_at = COALESCE(revoked_at, now())
        WHERE mailbox_id = NEW.id
          AND revoked_at IS NULL;

        UPDATE integration.mailbox_plugin_grants
        SET revoked_at = COALESCE(revoked_at, now()),
            updated_at = now()
        WHERE mailbox_id = NEW.id
          AND revoked_at IS NULL;
    END IF;
    RETURN NEW;
END;
$$;
ALTER FUNCTION public.urmail_revoke_mailbox_plugin_access() OWNER TO urmail_platform;
REVOKE ALL ON FUNCTION public.urmail_revoke_mailbox_plugin_access() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_mailboxes_revoke_plugin_access ON public.mailboxes;
CREATE TRIGGER trg_mailboxes_revoke_plugin_access
    AFTER UPDATE ON public.mailboxes
    FOR EACH ROW
    EXECUTE FUNCTION public.urmail_revoke_mailbox_plugin_access();