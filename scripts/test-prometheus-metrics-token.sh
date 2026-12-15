#!/usr/bin/env bash
# Unit tests for scripts/prometheus-metrics-token.sh.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=scripts/prometheus-metrics-token.sh
. "$ROOT/scripts/prometheus-metrics-token.sh"

PASS=0
FAIL=0
pass() { PASS=$((PASS + 1)); printf 'PASS: %s\n' "$1"; }
fail() { FAIL=$((FAIL + 1)); printf 'FAIL: %s\n' "$1" >&2; }

TMP="$(mktemp -d)"
trap 'chmod -R u+w "$TMP" 2>/dev/null || true; rm -rf "$TMP"' EXIT

file_perm() {
    if stat -f '%Lp' "$1" >/dev/null 2>&1; then
        stat -f '%Lp' "$1"
    else
        stat -c '%a' "$1"
    fi
}

# 1. Valid 48-char token writes exact bytes with no trailing newline, mode 0400, and no stdout leak.
TOK1="0123456789abcdef0123456789abcdef0123456789abcdef"
ENV1="$TMP/env1"
DATA1="$TMP/data1"
printf 'OTHER=1\nURMAIL_METRICS_TOKEN=%s\n' "$TOK1" > "$ENV1"
out1=$(sync_prometheus_metrics_token "$ENV1" "$DATA1" 2>&1)
TARGET1="$DATA1/config/prometheus/metrics.token"
if [ -f "$TARGET1" ] && [ "$(wc -c < "$TARGET1" | tr -d ' ')" = "48" ] && [ "$(cat "$TARGET1")" = "$TOK1" ] && [ "$(file_perm "$TARGET1")" = "400" ] && [ -z "$out1" ]; then
    pass "writes 48-byte token without trailing newline, mode 0400, silent output"
else
    fail "unexpected target state: perm=$(file_perm "$TARGET1" 2>/dev/null || echo missing) bytes=$(wc -c < "$TARGET1" 2>/dev/null || echo 0) out=$out1"
fi

# 2. Idempotent re-run succeeds and leaves no temp files.
sync_prometheus_metrics_token "$ENV1" "$DATA1"
leftover=$(find "$DATA1/config/prometheus" -name '.*' | wc -l | tr -d ' ')
if [ "$leftover" = "0" ] && [ "$(cat "$TARGET1")" = "$TOK1" ]; then
    pass "idempotent re-run leaves no temp files"
else
    fail "idempotent re-run failed (leftover=$leftover)"
fi

# 3. Token rotation updates target atomically.
TOK2="fedcba9876543210fedcba9876543210fedcba9876543210"
printf 'URMAIL_METRICS_TOKEN="%s"\n' "$TOK2" > "$ENV1"
sync_prometheus_metrics_token "$ENV1" "$DATA1"
if [ "$(cat "$TARGET1")" = "$TOK2" ] && [ "$(wc -c < "$TARGET1" | tr -d ' ')" = "48" ] && [ "$(file_perm "$TARGET1")" = "400" ]; then
    pass "quoted token rotation updates metrics.token atomically"
else
    fail "rotation failed: got bytes=$(wc -c < "$TARGET1" 2>/dev/null || echo 0)"
fi

# 4. Short token (<32 chars) rejected fail-closed.
ENV_SHORT="$TMP/env_short"
printf 'URMAIL_METRICS_TOKEN=short_token\n' > "$ENV_SHORT"
if ! sync_prometheus_metrics_token "$ENV_SHORT" "$TMP/data_short" >/dev/null 2>&1; then
    pass "rejects token shorter than 32 chars"
else
    fail "accepted short token"
fi

# 5. Token containing whitespace rejected fail-closed.
ENV_WS="$TMP/env_ws"
printf 'URMAIL_METRICS_TOKEN=0123456789abcdef 0123456789abcdef\n' > "$ENV_WS"
if ! sync_prometheus_metrics_token "$ENV_WS" "$TMP/data_ws" >/dev/null 2>&1; then
    pass "rejects token with whitespace"
else
    fail "accepted token with whitespace"
fi

# 6. Symlink target rejected fail-closed.
DATA_SYM="$TMP/data_sym"
mkdir -p "$DATA_SYM/config/prometheus"
ln -s /tmp/nonexistent-target "$DATA_SYM/config/prometheus/metrics.token"
if ! sync_prometheus_metrics_token "$ENV1" "$DATA_SYM" >/dev/null 2>&1; then
    pass "rejects symlink at metrics.token"
else
    fail "accepted symlink at metrics.token"
fi

printf '\nSummary: %d passed, %d failed\n' "$PASS" "$FAIL"
[ "$FAIL" -eq 0 ]
