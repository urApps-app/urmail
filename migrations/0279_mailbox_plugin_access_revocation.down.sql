-- Remove the mailbox plugin access revocation trigger added by 0279
-- (X-043abfa08e), returning to the migration 0187 state (no revocation of
-- plugin links/grants on mailbox credential changes).
DROP TRIGGER IF EXISTS trg_mailboxes_revoke_plugin_access ON public.mailboxes;
DROP FUNCTION IF EXISTS public.urmail_revoke_mailbox_plugin_access();