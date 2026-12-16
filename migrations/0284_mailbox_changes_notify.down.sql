-- Revert M0-B2 mailbox_changes notify trigger and trashed column.

DROP TRIGGER IF EXISTS trg_public_mailbox_changes_notify ON public.mailbox_changes;
DROP FUNCTION IF EXISTS public.trg_mailbox_changes_notify();

ALTER TABLE public.mailbox_changes
    DROP COLUMN IF EXISTS trashed;
