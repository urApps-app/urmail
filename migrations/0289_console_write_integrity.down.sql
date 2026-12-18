DROP TRIGGER rotate_plugin_config_revision ON integration.plugins;
DROP FUNCTION integration.rotate_plugin_config_revision();
ALTER TABLE integration.plugins DROP COLUMN config_revision;
DROP TRIGGER revoke_inactive_mailbox_access ON public.mailboxes;
DROP FUNCTION public.urmail_revoke_inactive_mailbox_access();
