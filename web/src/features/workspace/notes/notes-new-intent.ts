/**
 * In-app intent token for the `?new=1` notes deep link.
 *
 * In-app entry points (workspace home, command palette) record the intent
 * when the member actually clicks their "new note" action. The notes page
 * then honors `?new=1` only for that click. A bare cross-site or attacker
 * link that merely navigates the member to `/workspace/notes?new=1` has no
 * token and can no longer trigger the auto-create POST.
 * (F-5da20a7e1b)
 */
const NOTES_NEW_INTENT_KEY = "urmail.notes.new_intent";

export function markNotesNewIntent(): void {
  try {
    sessionStorage.setItem(NOTES_NEW_INTENT_KEY, "1");
  } catch {
    // Storage unavailable: the deep link will not auto-create.
  }
}

export function consumeNotesNewIntent(): boolean {
  try {
    if (sessionStorage.getItem(NOTES_NEW_INTENT_KEY) !== "1") return false;
    sessionStorage.removeItem(NOTES_NEW_INTENT_KEY);
    return true;
  } catch {
    return false;
  }
}
