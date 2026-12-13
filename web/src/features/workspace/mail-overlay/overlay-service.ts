/**
 * Shell mail overlay service (residual R2 / review N2).
 *
 * A plugin app reaches the host through the iframe bridge. Opening a message
 * or a composer used to `navigate()` to the popout routes, which swapped the
 * routed page and unmounted the app iframe: coming back remounted the app and
 * lost its in-memory state. The workspace shell now registers one overlay
 * service for the whole workbench; the bridge asks it first and only falls
 * back to navigation when no shell is listening (window popouts, tests,
 * legacy hosts).
 *
 * The registry is module level on purpose: `executeWorkspaceFrameAction` is a
 * plain function called from bridge message handlers, not a hook, and the
 * overlay lives outside the app frame's React tree.
 */
import { saveDraft } from "@/features/mailbox/mailbox-api";
import { splitComposeAddresses } from "@/features/mail/popout-url";
import {
  COMPOSER_LIMITS,
  composerQueryFromParams,
} from "../apps/workspace-bridge-data";

/** A message to read inside the shell overlay. */
export interface MailOverlayMessageRequest {
  folder: string;
  uid: number;
  uidValidity?: number;
}

/** Server draft identity to resume (bridge body, or a reply saved by the reader). */
export interface MailComposeDraftRef {
  folder: string;
  uid: number;
  uidValidity?: number;
}

/** Prefill fields of a composer opened without any body. */
export interface MailOverlayComposeFields {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
}

/** Either startup fields or a saved draft to load; never both. */
export interface MailOverlayComposeRequest {
  fields?: MailOverlayComposeFields;
  draft?: MailComposeDraftRef;
}

/**
 * What the shell overlay advertises to the bridge. Every method reports
 * whether it handled the request; `false` (or an unregistered service) means
 * the caller keeps its old navigation behaviour.
 */
export interface MailOverlayService {
  openMessage: (request: MailOverlayMessageRequest) => boolean;
  openComposer: (request?: MailOverlayComposeRequest) => boolean;
  close: () => void;
}

let registeredService: MailOverlayService | null = null;

/** Mount callback: the latest mounted shell wins; the returned teardown unregisters it. */
export function registerMailOverlayService(
  service: MailOverlayService,
): () => void {
  registeredService = service;
  return () => {
    if (registeredService === service) registeredService = null;
  };
}

export function getMailOverlayService(): MailOverlayService | null {
  return registeredService;
}

/** Test/teardown helper: drop whichever service is registered. */
export function resetMailOverlayService(): void {
  registeredService = null;
}

export function openMailOverlayMessage(
  request: MailOverlayMessageRequest,
): boolean {
  return registeredService?.openMessage(request) ?? false;
}

export function openMailOverlayComposer(
  request?: MailOverlayComposeRequest,
): boolean {
  return registeredService?.openComposer(request) ?? false;
}

export const MAIL_OVERLAY_FOLDER_MAX = 256;

/**
 * Validate the bridge `openMessage` params for the overlay. Mirrors the
 * bounds of `messagePathFromParams` so both paths accept the same payloads;
 * an invalid request returns null and the caller keeps its own fallback.
 */
export function normalizeMailOverlayMessage(
  params: Record<string, unknown>,
): MailOverlayMessageRequest | null {
  const folder = typeof params.folder === "string" ? params.folder.trim() : "";
  const uid = Number(params.uid);
  if (
    !folder ||
    folder.length > MAIL_OVERLAY_FOLDER_MAX ||
    !Number.isSafeInteger(uid) ||
    uid <= 0
  ) {
    return null;
  }
  const rawValidity = Number(params.uid_validity ?? params.uidValidity);
  const uidValidity =
    Number.isSafeInteger(rawValidity) && rawValidity > 0
      ? rawValidity
      : undefined;
  return { folder, uid, uidValidity };
}

/** Bridge `openComposer` startup fields, clamped like the compose route. */
export function normalizeMailOverlayComposeFields(
  params: Record<string, unknown>,
): MailOverlayComposeFields {
  const query = composerQueryFromParams(params);
  return {
    to: splitComposeAddresses(query.get("to")),
    cc: splitComposeAddresses(query.get("cc")),
    bcc: splitComposeAddresses(query.get("bcc")),
    subject: query.get("subject") ?? "",
  };
}

/**
 * Save a bridge `openComposer` body as a server draft so the overlay opens on
 * the same durable draft the compose route used to open. The body never enters
 * a URL, and a failed save returns null so the app stays mounted.
 */
export async function saveMailOverlayComposerDraft(
  params: Record<string, unknown>,
): Promise<MailComposeDraftRef | null> {
  const query = composerQueryFromParams(params);
  const body =
    typeof params.body === "string"
      ? params.body.slice(0, COMPOSER_LIMITS.body)
      : "";
  if (!body.trim()) return null;
  try {
    const saved = await saveDraft({
      to: splitComposeAddresses(query.get("to")),
      cc: splitComposeAddresses(query.get("cc")),
      bcc: splitComposeAddresses(query.get("bcc")),
      subject: query.get("subject") ?? "",
      text: body,
    });
    if (!saved.saved || !saved.uid || !saved.name_enc) return null;
    return {
      folder: saved.name_enc,
      uid: saved.uid,
      uidValidity: saved.uid_validity,
    };
  } catch {
    return null;
  }
}
