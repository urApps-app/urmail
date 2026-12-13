/**
 * Mailbox identity resolution shared by the compose dock, the inline reply,
 * and both mail popouts (review F3/Q5).
 *
 * The rule set lives here once so a reply created in a popped-out reading
 * window picks the same From address as one created inside the workbench.
 */
import {
  getMailboxSettings,
  listMailboxIdentities,
  type MailboxAddress,
  type MailboxIdentity,
  type MailboxSettingsView,
} from "@/features/mailbox/mailbox-api";

export interface IdentityDraft {
  from?: string;
  mode?: "new" | "reply" | "reply-all" | "forward" | "draft";
  replyRecipients?: string[];
}

/**
 * Pick the From address for a draft. An explicit draft From always wins;
 * otherwise the mailbox default applies, except that replies pin the identity
 * that actually received the message when `reply_identity !== "default"`.
 */
export function chooseMailboxIdentity(
  settings: MailboxSettingsView,
  identities: MailboxIdentity[],
  draft: IdentityDraft,
): string {
  // A settings response may omit preferences (older payloads, partial test
  // fixtures); never assume the object exists.
  const prefs = settings.preferences ?? {};
  const allowed = new Set(
    identities.map((value) => value.address.toLowerCase()),
  );
  if (draft.from) return draft.from;
  const preferredDefault = prefs.default_from;
  const fallback =
    typeof preferredDefault === "string" &&
    allowed.has(preferredDefault.toLowerCase())
      ? preferredDefault
      : settings.address;
  if (
    (draft.mode === "reply" || draft.mode === "reply-all") &&
    prefs.reply_identity !== "default"
  ) {
    const match = draft.replyRecipients?.find((value) =>
      allowed.has(value.toLowerCase()),
    );
    if (match) return match.toLowerCase();
  }
  return fallback;
}

export interface ReplyIdentityMessage {
  from?: MailboxAddress[];
  reply_to?: MailboxAddress[];
  to?: MailboxAddress[];
  cc?: MailboxAddress[];
}

function addressesOf(message: ReplyIdentityMessage): string[] {
  return [
    ...(message.to ?? []),
    ...(message.cc ?? []),
    ...(message.reply_to ?? []),
    ...(message.from ?? []),
  ]
    .map((address) => address?.email?.trim())
    .filter((email): email is string => Boolean(email));
}

/**
 * Resolve the From address for a reply/reply-all draft from an existing
 * message. Returns undefined when the mailbox cannot send as any candidate,
 * leaving the composer free to fall back to its own default.
 */
export function resolveReplyFrom(
  message: ReplyIdentityMessage,
  settings: MailboxSettingsView | null | undefined,
  identities: MailboxIdentity[],
): string | undefined {
  if (!settings) return undefined;
  const chosen = chooseMailboxIdentity(settings, identities, {
    mode: "reply",
    replyRecipients: addressesOf(message),
  });
  if (!chosen) return undefined;
  const sendable = new Set(
    [settings.address, ...identities.map((identity) => identity.address)]
      .filter((address): address is string => Boolean(address))
      .map((address) => address.toLowerCase()),
  );
  return sendable.has(chosen.toLowerCase()) ? chosen : undefined;
}

/**
 * Default From shown by a fresh composer: the preferred default identity
 * when it is sendable, else the primary identity, else the mailbox address.
 */
export function defaultComposeFrom(
  settings: MailboxSettingsView | null | undefined,
  identities: MailboxIdentity[],
): string {
  const sendable = new Set(
    [...identities.map((identity) => identity.address), settings?.address]
      .filter((address): address is string => Boolean(address))
      .map((address) => address.toLowerCase()),
  );
  const prefs = settings?.preferences ?? {};
  const preferred = prefs.default_from;
  if (typeof preferred === "string" && sendable.has(preferred.toLowerCase()))
    return preferred;
  const primary = identities.find((identity) => identity.primary)?.address;
  if (primary && sendable.has(primary.toLowerCase())) return primary;
  return identities[0]?.address || settings?.address || "";
}

/** Load what an out-of-workbench composer needs to resolve its From. */
export async function loadComposeIdentity(): Promise<{
  settings: MailboxSettingsView | null;
  identities: MailboxIdentity[];
}> {
  const [settings, identityResult] = await Promise.all([
    getMailboxSettings().catch(() => null),
    listMailboxIdentities().catch(() => ({ identities: [] })),
  ]);
  return { settings, identities: identityResult.identities ?? [] };
}
