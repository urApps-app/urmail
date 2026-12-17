-- Legacy executions use operation_id as the provider request ID. Preserve
-- their identity until a confirmed release and a fresh reservation coincide.
ALTER TABLE workspace.ai_operations
    ADD COLUMN execution_id text NOT NULL DEFAULT '',
    ADD COLUMN released_attempts jsonb NOT NULL DEFAULT '[]'::jsonb;

-- Temporary encrypted uploads are scoped to one binding and submission.
CREATE TABLE public.plugin_delivery_uploads (
    tenant_id bigint NOT NULL,
    mailbox_id bigint NOT NULL REFERENCES public.mailboxes(id) ON DELETE CASCADE,
    plugin_id text NOT NULL,
    link_id bigint NOT NULL,
    submission_key text NOT NULL,
    part_id text NOT NULL CHECK (length(part_id)=64),
    size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
    sealed_body text NOT NULL,
    expires_at timestamptz NOT NULL DEFAULT now()+interval '30 minutes',
    PRIMARY KEY (tenant_id, mailbox_id, plugin_id, link_id, submission_key, part_id)
);
CREATE INDEX plugin_delivery_upload_expiry ON public.plugin_delivery_uploads(expires_at);
ALTER TABLE public.plugin_delivery_uploads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.plugin_delivery_uploads FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.plugin_delivery_uploads FROM PUBLIC,urmail_app;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.plugin_delivery_uploads TO urmail_platform;
CREATE POLICY platform_upload ON public.plugin_delivery_uploads TO urmail_platform USING (true) WITH CHECK (true);
ALTER TABLE public.plugin_delivery_uploads OWNER TO urmail_platform;
