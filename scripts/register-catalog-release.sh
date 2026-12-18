#!/usr/bin/env bash
# Run inside the pinned core checkout. Verify the published asset even on retry.
set -euo pipefail
: "${CATALOG_DISPATCH_TOKEN:?Missing catalog dispatch token}"
: "${GITHUB_REPOSITORY:?}" "${GITHUB_REF_NAME:?}" "${RELEASE_ASSET:?}"
id="${RELEASE_ASSET%.urplug}"
version="${GITHUB_REF_NAME#v}"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/v2"
url="https://github.com/$GITHUB_REPOSITORY/releases/download/$GITHUB_REF_NAME/$RELEASE_ASSET"
curl --retry 4 --retry-all-errors --max-time 120 --max-filesize 67108864 --proto "=https" --proto-redir "=https" -fsSL "$url" -o "$tmp/$RELEASE_ASSET"
if [[ -f "../dist/$RELEASE_ASSET" ]]; then
  cmp "../dist/$RELEASE_ASSET" "$tmp/$RELEASE_ASSET"
fi
check=("$RUNNER_TEMP/catalog-receipt" "$tmp/$RELEASE_ASSET" "$id" "$version" "$GITHUB_REPOSITORY")
digest="$("${check[@]}")"
payload="$(jq -cn --arg repo "$GITHUB_REPOSITORY" --arg tag "$GITHUB_REF_NAME" --arg asset "$RELEASE_ASSET" --arg digest "$digest" \
  '{event_type:"extension-released",client_payload:{kind:"plugin",repo:$repo,tag:$tag,asset:$asset,digest:$digest}}')"
curl -fsS --max-time 30 -X POST -H "Authorization: Bearer $CATALOG_DISPATCH_TOKEN" \
  -H "Accept: application/vnd.github+json" https://api.github.com/repos/urApps-app/urmail-catalog/dispatches -d "$payload"
unset CATALOG_DISPATCH_TOKEN
fetch() {
  local path
  for path in index.json index.json.sig v2/index.json v2/index.json.sig; do
    curl --max-time 20 -fsSL "https://raw.githubusercontent.com/urApps-app/urmail-catalog/main/$path?check=$GITHUB_RUN_ID-$1" -o "$tmp/$path" || return 1
  done
}
for attempt in {1..45}; do
  sleep 15
  if fetch "$attempt" && "${check[@]}" "$tmp"; then exit 0; fi
done
echo "::error::Registration incomplete. Retry this run to register the original signed asset." >&2
exit 1
