/**
 * Pending-state binding for plugin OAuth round trips.
 *
 * The callback URL (`?plugin_oauth_id=&code=&state=`) arrives in the
 * browser address bar, so its parameters are attacker-suppliable. The
 * callback handler therefore only completes a flow whose `state` was
 * recorded here when the member actually opened the plugin's connect link
 * in this browser, within the TTL, and only once (the record is consumed).
 *
 * Stored in `localStorage` (rather than `sessionStorage`) because the connect
 * link opens with `target="_blank" rel="noopener noreferrer"`, which starts a
 * fresh browsing context with an empty `sessionStorage` in real browsers.
 * (F-1544a40977)
 */
const PENDING_KEY_PREFIX = "urmail.plugin_oauth.pending.";
export const PLUGIN_OAUTH_PENDING_TTL_MS = 15 * 60 * 1000;

interface PendingOAuthRecord {
  state: string;
  expiresAt: number;
}

function parsePendingRecord(raw: string | null): PendingOAuthRecord | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<PendingOAuthRecord> | null;
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof parsed.state === "string" &&
      parsed.state.length > 0 &&
      typeof parsed.expiresAt === "number" &&
      Number.isFinite(parsed.expiresAt)
    ) {
      return { state: parsed.state, expiresAt: parsed.expiresAt };
    }
  } catch {
    // Malformed or legacy entry.
  }
  return null;
}

function pruneExpiredPendingStates(now: number): void {
  try {
    const expiredKeys: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith(PENDING_KEY_PREFIX)) continue;
      const record = parsePendingRecord(localStorage.getItem(key));
      if (!record || record.expiresAt <= now) {
        expiredKeys.push(key);
      }
    }
    for (const key of expiredKeys) {
      localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage enumeration errors.
  }
}

export function recordPluginOAuthPendingState(
  pluginId: string,
  authorizeUrl: URL,
  now = Date.now(),
): void {
  const state = authorizeUrl.searchParams.get("state")?.trim() ?? "";
  if (!pluginId || !state) return;
  try {
    pruneExpiredPendingStates(now);
    const record: PendingOAuthRecord = {
      state,
      expiresAt: now + PLUGIN_OAUTH_PENDING_TTL_MS,
    };
    localStorage.setItem(PENDING_KEY_PREFIX + pluginId, JSON.stringify(record));
  } catch {
    // Storage unavailable: the callback will be refused (fail-closed).
  }
}

export function consumePluginOAuthPendingState(
  pluginId: string,
  state: string,
  now = Date.now(),
): boolean {
  if (!pluginId || !state) return false;
  try {
    pruneExpiredPendingStates(now);
    const key = PENDING_KEY_PREFIX + pluginId;
    const raw = localStorage.getItem(key);
    if (raw === null) return false;
    localStorage.removeItem(key);
    const record = parsePendingRecord(raw);
    if (!record || record.expiresAt <= now) return false;
    return record.state === state;
  } catch {
    return false;
  }
}
