/**
 * Pending-state binding for plugin OAuth round trips.
 *
 * The callback URL (`?plugin_oauth_id=&code=&state=`) arrives in the
 * browser address bar, so its parameters are attacker-suppliable. The
 * callback handler therefore only completes a flow whose `state` was
 * recorded here when the member actually opened the plugin's connect link
 * in this browser, and only once (the record is consumed).
 * (F-1544a40977)
 */
const PENDING_KEY_PREFIX = "urmail.plugin_oauth.pending.";

export function recordPluginOAuthPendingState(
  pluginId: string,
  authorizeUrl: URL,
): void {
  const state = authorizeUrl.searchParams.get("state")?.trim() ?? "";
  if (!pluginId || !state) return;
  try {
    sessionStorage.setItem(PENDING_KEY_PREFIX + pluginId, state);
  } catch {
    // Storage unavailable: the callback will be refused (fail-closed).
  }
}

export function consumePluginOAuthPendingState(
  pluginId: string,
  state: string,
): boolean {
  if (!pluginId || !state) return false;
  try {
    const key = PENDING_KEY_PREFIX + pluginId;
    const pending = sessionStorage.getItem(key);
    if (pending === null) return false;
    sessionStorage.removeItem(key);
    return pending === state;
  } catch {
    return false;
  }
}
