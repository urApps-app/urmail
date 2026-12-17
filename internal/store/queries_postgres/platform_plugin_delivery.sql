-- name: PlatformLockDeliveryUploads :exec
SELECT pg_advisory_xact_lock(hashtextextended('plugin-delivery:' || sqlc.arg(mailbox_id)::bigint::text,0));

-- name: PlatformReapDeliveryUploads :exec
DELETE FROM public.plugin_delivery_uploads WHERE expires_at<=now();

-- name: PlatformDeliveryUsage :one
SELECT count(*) AS parts,coalesce(sum(size_bytes),0)::bigint AS total
FROM public.plugin_delivery_uploads WHERE tenant_id=$1 AND mailbox_id=$2;

-- name: PlatformStageDeliveryUpload :exec
INSERT INTO public.plugin_delivery_uploads (tenant_id,mailbox_id,plugin_id,link_id,submission_key,part_id,size_bytes,sealed_body)
VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
ON CONFLICT (tenant_id,mailbox_id,plugin_id,link_id,submission_key,part_id)
DO UPDATE SET expires_at=now()+interval '30 minutes';

-- name: PlatformReadDeliveryUpload :one
SELECT sealed_body FROM public.plugin_delivery_uploads
WHERE tenant_id=$1 AND mailbox_id=$2 AND plugin_id=$3 AND link_id=$4 AND submission_key=$5 AND part_id=$6 AND expires_at>now();

-- name: PlatformClearDeliveryUploads :exec
DELETE FROM public.plugin_delivery_uploads
WHERE tenant_id=$1 AND mailbox_id=$2 AND plugin_id=$3 AND link_id=$4 AND submission_key=$5;
