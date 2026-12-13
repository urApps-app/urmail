export { MailOverlayProvider } from "./mail-overlay-provider";
export { MailOverlayRead } from "./mail-overlay-read";
export { MailOverlayCompose } from "./mail-overlay-compose";
export {
  MAIL_OVERLAY_FOLDER_MAX,
  getMailOverlayService,
  normalizeMailOverlayComposeFields,
  normalizeMailOverlayMessage,
  openMailOverlayComposer,
  openMailOverlayMessage,
  registerMailOverlayService,
  resetMailOverlayService,
  saveMailOverlayComposerDraft,
  type MailComposeDraftRef,
  type MailOverlayComposeFields,
  type MailOverlayComposeRequest,
  type MailOverlayMessageRequest,
  type MailOverlayService,
} from "./overlay-service";
