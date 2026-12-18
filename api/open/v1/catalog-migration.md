# Catalog client migration for 2.15

Use the existing authenticated super-admin session with plugin read and write scopes.
A first install without activation can still POST only `source_id`, `id` and
`version` to `/api/open/v1/plugins/install-from-catalog` with step-up verification.
Never use this route for an already installed application.

For activation during installation, upgrade or compatibility recovery, inspect
the current recommendation and preview its exact version. The example uses
the same authenticated session throughout. The operator must check the
publisher, version, digest, audience, declared permissions and required steps.

```sh
set -eu
api="$ORIGIN/api/open/v1"
target='{"source_id":1,"id":"telegram-bot","version":"4.6.2","action":"upgrade"}'
curl -fsS -b "$COOKIE_FILE" --json "$target" "$api/catalog/preview" > review.json
jq . review.json
```

After review, create a separate `approval.json` with the accepted `digest`,
`approved_scopes` (union of scopes and delegated scopes), `approved_hosts`
and `approved_host_capabilities`. Include empty arrays explicitly. Stop if the
operator does not approve the full request. Do not automatically echo grants.

```sh
jq -es '.[0] as $r | .[1] as $a |
  if $r.signature_valid and ($r.release.digest == $a.digest) then
    $a + {source_id:$r.source_id, id:$r.id, version:$r.release.version,
          review_id:$r.review_id, auto_enable:false}
  else error("review mismatch") end' review.json approval.json > confirmed.json
curl -fsS -b "$COOKIE_FILE" -H "X-UrMail-Step-Up: $STEP_UP" \
  --json @confirmed.json "$api/plugins/telegram-bot/upgrade-from-catalog"
```

For recovery preview `restore` and POST to `plugins/{id}/restore-from-catalog`.
Recovery requires an incompatible disabled app, verified compatible data and a
strictly older package. For first activation preview `install` and explicitly
select `auto_enable:true` on the install endpoint. Inspect `enabled` and
`enable_error` separately. An upgrade with `pending_approval:true` has not
activated the new version. A receipt expires after ten minutes or a gateway restart.
On conflict or expiry, obtain a new preview and repeat the review. On a timeout,
check `GET /plugins` before attempting another write.

For a separately installed catalog app, read `GET /plugins` and pass `version`,
`digest` (the installed `image_digest`, not the archive hash) and all three
explicit approval arrays to `plugins/{id}/enable`. For staged approval use
`staged_version`, `staged_digest` and `staged_manifest` on `plugins/{id}/restore`
with `approve_expanded:true` only after review. Retain step-up authentication.

For built-in and package visibility policies read the current policy from
`/api/v1/apps/builtin/{id}/visibility` or `/api/v1/plugins/{id}/visibility`.
Include its opaque string `version` in the PUT. A built-in switch may send only
`version` and `deny_all`. On HTTP 409 re-read the audience before editing.
