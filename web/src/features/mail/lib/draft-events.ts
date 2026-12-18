// Invalidation hints never carry a subject, body, address or proof. Only a
// live read may confirm absence, ownership, replacement or delivery state.
interface DraftHint {
  uid: number;
  validity: number;
  folder?: string;
}
const eventKey = "urmail.mail.draft-changed";

export function announceDraftChange(
  uid?: number,
  validity?: number,
  folder?: string,
) {
  if (!uid || !validity || typeof window === "undefined") return;
  const hint: DraftHint = { uid, validity, folder };
  window.dispatchEvent(new CustomEvent(eventKey, { detail: hint }));
  try {
    localStorage.setItem(eventKey, JSON.stringify(hint));
    localStorage.removeItem(eventKey);
  } catch {
    /* Focus and list refresh are independent fallback paths. */
  }
}

export function observeDraft(
  folder: string,
  uid: number,
  validity: number,
  run: () => void,
) {
  const changed = (hint: DraftHint) => {
    if (
      hint?.uid === uid &&
      hint.validity === validity &&
      (!hint.folder || hint.folder === folder)
    )
      run();
  };
  const otherTab = (event: StorageEvent) => {
    if (event.key !== eventKey || !event.newValue) return;
    try {
      changed(JSON.parse(event.newValue));
    } catch {
      /* Ignore malformed hints. */
    }
  };
  const local = (event: Event) =>
    changed((event as CustomEvent<DraftHint>).detail);
  window.addEventListener(eventKey, local);
  window.addEventListener("storage", otherTab);
  window.addEventListener("focus", run);
  return () => {
    window.removeEventListener(eventKey, local);
    window.removeEventListener("storage", otherTab);
    window.removeEventListener("focus", run);
  };
}
