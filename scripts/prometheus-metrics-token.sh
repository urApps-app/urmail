#!/usr/bin/env bash
# Shared helper sourced by install.sh and upgrade.sh to provision
# <data_root>/config/prometheus/metrics.token from URMAIL_METRICS_TOKEN in .env.
#
# Security & runtime contract:
#   - internal/api/middleware/metrics_access.go requires len >= 32 and NO
#     whitespace or trailing newline.
#   - prom/prometheus runs as UID/GID 65534 (nobody) and mounts
#     <data_root>/config/prometheus at /etc/prometheus/conf:ro.
#   - Never prints the token value or passes it in external command arguments.

sync_prometheus_metrics_token() {
    local env_file=$1 data_root=$2
    [ -f "$env_file" ] || { printf 'metrics.token sync: env file missing: %s\n' "$env_file" >&2; return 1; }
    [ -n "$data_root" ] || { printf 'metrics.token sync: data root is empty\n' >&2; return 1; }

    local token=""
    token=$(awk -F= '/^[[:space:]]*URMAIL_METRICS_TOKEN=/{
        sub(/^[[:space:]]*URMAIL_METRICS_TOKEN=/, "")
        sub(/\r$/, "")
        if ((substr($0, 1, 1) == "\"" && substr($0, length($0), 1) == "\"") ||
            (substr($0, 1, 1) == "'"'"'" && substr($0, length($0), 1) == "'"'"'")) {
            $0 = substr($0, 2, length($0) - 2)
        }
        print
        exit
    }' "$env_file")

    if [ -z "$token" ]; then
        printf 'metrics.token sync: URMAIL_METRICS_TOKEN is missing or empty in %s\n' "$env_file" >&2
        return 1
    fi
    if [ "${#token}" -lt 32 ]; then
        printf 'metrics.token sync: URMAIL_METRICS_TOKEN must be at least 32 characters\n' >&2
        return 1
    fi
    case "$token" in
        *[[:space:]]*)
            printf 'metrics.token sync: URMAIL_METRICS_TOKEN must not contain whitespace\n' >&2
            return 1
            ;;
    esac

    local prom_dir="$data_root/config/prometheus"
    local target="$prom_dir/metrics.token"

    mkdir -p "$prom_dir"
    if [ "$(id -u)" -eq 0 ]; then
        chown 0:0 "$prom_dir"
    fi
    chmod 0755 "$prom_dir"

    if [ -L "$target" ]; then
        printf 'metrics.token sync: refusing symlink at %s\n' "$target" >&2
        return 1
    fi

    local tmp
    tmp=$(umask 077 && mktemp "$prom_dir/.metrics.token.tmp.XXXXXX") || return 1
    if ! printf '%s' "$token" > "$tmp"; then
        rm -f "$tmp"
        return 1
    fi

    if [ -f "$target" ] && cmp -s "$tmp" "$target"; then
        rm -f "$tmp"
        if [ "$(id -u)" -eq 0 ]; then
            chown 65534:65534 "$target"
        fi
        chmod 0400 "$target"
        return 0
    fi

    if [ "$(id -u)" -eq 0 ]; then
        chown 65534:65534 "$tmp"
    fi
    chmod 0400 "$tmp"
    mv -f "$tmp" "$target"
}
