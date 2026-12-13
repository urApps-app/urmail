/** Shared ink-on-paper control classes. Dialogs portal outside `.um-shell`, so tokens stay explicit. */

export type EditorMode = "split" | "edit" | "preview";
export type SidePanel = "none" | "revisions" | "comments";

export const BTN_PRIMARY =
  "h-8 gap-1.5 rounded-lg bg-[var(--um-cta)] px-3 text-xs font-medium text-[var(--um-cta-foreground)] hover:bg-[var(--um-cta-hover)]";
export const BTN_SECONDARY =
  "h-8 gap-1.5 rounded-lg border-[var(--um-border-strong)] bg-[var(--um-surface)] px-3 text-xs font-medium text-[var(--um-ink)] hover:bg-[var(--um-surface-subtle)]";
export const BTN_GHOST =
  "h-8 gap-1.5 rounded-lg px-2.5 text-xs font-medium text-[var(--um-ink-secondary)] hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)]";
export const BTN_GHOST_ACTIVE =
  "bg-[var(--um-nav-active)] text-[var(--um-ink)]";
export const ICON_GHOST =
  "h-8 w-8 rounded-lg text-[var(--um-ink-muted)] hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)]";
export const SEGMENT_BASE =
  "h-7 gap-1.5 rounded-full px-2.5 text-xs font-medium text-[var(--um-ink-secondary)] hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)]";
export const SEGMENT_ACTIVE =
  "bg-[var(--um-nav-active)] font-semibold text-[var(--um-ink)] hover:bg-[var(--um-nav-active)]";
export const FIELD =
  "rounded-lg border-[var(--um-border-strong)] bg-[var(--um-ground)] text-[13px] text-[var(--um-ink)] shadow-none placeholder:text-[var(--um-ink-muted)] focus-visible:ring-[var(--brand-primary)]";
export const LABEL = "text-xs font-medium text-[var(--um-ink-secondary)]";
export const SELECT_CONTENT =
  "border-[var(--um-border)] bg-[var(--um-surface)] text-[var(--um-ink)]";
export const DIALOG_CONTENT =
  "rounded-xl border-[var(--um-border)] bg-[var(--um-surface)] text-[var(--um-ink)] shadow-[var(--um-shadow-card)] sm:max-w-md sm:rounded-xl";
export const DIALOG_TITLE =
  "text-[17px] font-semibold leading-snug tracking-[-0.015em] text-[var(--um-ink)]";
export const DIALOG_DESC = "text-[13px] text-[var(--um-ink-muted)]";
