import { getMailboxAddress } from "@/features/mailbox/mailbox-api";

// Keep the capability in this document only. A copied URL, history replay,
// stale sessionStorage flag or reload must never create a note.
let intent: { id: string; mailbox: string } | undefined;

export function markNotesNewIntent() {
  intent = {
    id: crypto.randomUUID(),
    mailbox: (getMailboxAddress() || "").toLowerCase(),
  };
  return { newNoteIntent: intent.id };
}

export function consumeNotesNewIntent(
  state: unknown,
  mailbox: string,
): boolean {
  const id = (state as { newNoteIntent?: unknown } | null)?.newNoteIntent;
  if (!intent || id !== intent.id) return false;
  const current = intent;
  intent = undefined;
  return current.mailbox === mailbox;
}
