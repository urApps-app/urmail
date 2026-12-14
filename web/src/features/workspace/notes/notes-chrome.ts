import {
  wsBtnPrimary,
  wsBtnPrimarySm,
  wsBtnQuiet,
  wsBtnSecondary,
  wsBtnSecondarySm,
  wsDialogContent,
  wsDrawerContent,
  wsIconBtn,
  wsInput,
  wsInputSm,
  wsPopoverContent,
} from "@/features/workspace/components/vellum";

/** Shared Ink & Vellum Studio recipes for Notes (delegating to Wave 0 `vellum.ts`). */

export type EditorMode = "split" | "edit" | "preview";
export type SidePanel = "none" | "revisions" | "comments";

export const BTN_PRIMARY = wsBtnPrimarySm;
export const BTN_PRIMARY_LG = wsBtnPrimary;
export const BTN_SECONDARY = wsBtnSecondarySm;
export const BTN_SECONDARY_LG = wsBtnSecondary;
export const BTN_GHOST = wsBtnQuiet;
export const BTN_GHOST_ACTIVE =
  "bg-[var(--um-nav-active)] font-semibold text-[var(--um-ink-emphasis)]";
export const ICON_GHOST = wsIconBtn;
export const FIELD = `${wsInput} shadow-none`;
export const FIELD_SM = `${wsInputSm} shadow-none`;
export const LABEL = "text-xs font-medium text-[var(--um-ink-secondary)]";
export const SELECT_CONTENT = wsPopoverContent;
export const DIALOG_CONTENT = `${wsDialogContent} sm:max-w-md`;
export const DRAWER_SURFACE = wsDrawerContent;
export const DIALOG_TITLE =
  "text-[17px] font-semibold leading-snug tracking-[-0.015em] text-[var(--um-ink-emphasis)]";
export const DIALOG_DESC = "text-[13px] text-[var(--um-ink-secondary)]";
