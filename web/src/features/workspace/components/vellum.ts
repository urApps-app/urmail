/**
 * Ink & Vellum Studio — shared class recipes for the workspace surface.
 *
 * All values resolve to the registered `--um-*` tokens (theme-default.css) and
 * internal `--ws-*` tokens, so light/dark and Theme Manifest v3 style
 * variations follow automatically. Do not add hex colors, `dark:` classes, or
 * blue/indigo/sky Tailwind classes here or in consumers
 * (web/scripts/check-color-tokens.mjs).
 *
 * Brand blue (`--brand-primary`, `--um-brand-*`) is strictly budgeted to the
 * unread dot, the 3px reading indicator, focus rings, and selected search chip
 * outlines — never use it for CTA buttons, links, or counters.
 */

/* --------------------------------------------------------------------------
 * Legacy Vellum exports (backward-compatible, calibrated to Direction 01)
 * -------------------------------------------------------------------------- */

/** Paper card: ivory surface, warm hairline, quiet shadow. */
export const vellumCard =
  "rounded-[var(--um-radius-lg)] border border-[var(--um-border)] bg-[var(--um-surface)] shadow-[var(--um-shadow-card)]";

/** Card header row with a hairline underneath (title left, link/meta right). */
export const vellumCardHead =
  "flex items-center justify-between border-b border-[var(--um-border)] pb-3 mb-1";

export const vellumCardTitle =
  "text-sm font-semibold tracking-[-0.01em] text-[var(--um-ink)]";

/** Quiet text link: ink, underline on hover (no blue). */
export const vellumLink =
  "text-xs font-medium text-[var(--um-ink-secondary)] hover:text-[var(--um-ink)] hover:underline underline-offset-4";

/** Hairline-divided list row. */
export const vellumRow =
  "border-b border-[var(--um-border)] last:border-b-0 py-2.5";

/** Sidebar / folder nav item and its active ink-paper pill. */
export const vellumNavItem =
  "flex w-full items-center justify-between gap-2 rounded-[var(--um-radius-md)] px-2.5 py-1.5 text-[13px] text-[var(--um-ink-secondary)] transition-colors hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)]";
export const vellumNavItemActive =
  "bg-[var(--um-nav-active)] font-semibold text-[var(--um-ink-emphasis)]";

/** Small muted eyebrow above page titles (date, context). */
export const vellumEyebrow =
  "text-xs font-medium tracking-[0.02em] text-[var(--um-ink-muted)]";

/** Page title: calibrated 22px display / greeting scale. */
export const vellumPageTitle =
  "text-[22px] font-semibold leading-[1.25] tracking-[-0.02em] text-[var(--um-ink-emphasis)]";

/** Soft status tags. Terracotta = overdue/urgent, amber = attention. */
export const vellumTag =
  "inline-flex items-center rounded-[var(--um-radius-sm)] px-1.5 py-0.5 text-[11.5px] bg-[var(--um-surface-muted)] text-[var(--um-ink-secondary)] tabular-nums";
export const vellumTagTerracotta =
  "inline-flex items-center rounded-[var(--um-radius-sm)] px-1.5 py-0.5 text-[11.5px] font-medium bg-[var(--um-warning-fill)] text-[var(--um-warning-text)] tabular-nums";
export const vellumTagAmber =
  "inline-flex items-center rounded-[var(--um-radius-sm)] px-1.5 py-0.5 text-[11.5px] font-medium bg-[var(--um-warning-fill-soft)] text-[var(--um-warning-text-strong)] tabular-nums";

/** Hairline text input on paper surface (36px form tier). */
export const vellumInput =
  "h-9 rounded-[var(--um-radius-md)] border border-[var(--um-border-strong)] bg-[var(--um-surface)] px-3 text-[13px] text-[var(--um-ink)] placeholder:text-[var(--um-ink-muted)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]";

/** 44px single-line toolbar strip. */
export const vellumToolbar =
  "flex h-11 items-center gap-1 border-b border-[var(--um-border)] bg-[var(--um-ground)] px-2";

/** Capsule control group inside a toolbar. */
export const vellumToolbarGroup =
  "inline-flex items-center gap-0.5 rounded-full border border-[var(--um-border)] p-0.5";

/** Compact list/item card surface. */
export const vellumItemCard =
  "rounded-[var(--um-radius-md)] border border-[var(--um-border)] bg-[var(--um-surface)] px-3 py-2.5";

/**
 * Hover/focus reveal for secondary actions. Touch devices keep actions visible
 * (`@media (hover: none)`). Pair with a `group` ancestor.
 */
export const vellumHoverActions =
  "opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100";

/** Icon-only control; expands to 44px touch target when hover is unavailable. */
export const vellumIconButton =
  "inline-flex h-8 w-8 items-center justify-center rounded-[var(--um-radius-md)] text-[var(--um-ink-secondary)] transition-colors ws-press hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)] min-h-8 min-w-8 [@media(hover:none)]:min-h-11 [@media(hover:none)]:min-w-11";

/* --------------------------------------------------------------------------
 * Unified Workspace Recipes (Direction 01 — 2-tier heights: h-8 / h-9)
 * -------------------------------------------------------------------------- */

/** 2-tier height tokens: 32px toolbar/inline tier vs 36px primary/form tier. */
export const wsControlToolbar = "h-8";
export const wsControlPrimary = "h-9";

const wsBtnShared =
  "inline-flex items-center justify-center gap-1.5 rounded-[var(--um-radius-md)] text-[13px] font-medium whitespace-nowrap transition-colors ws-press focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)] focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--um-ground)] disabled:pointer-events-none disabled:opacity-50";

/** Primary ink CTA button (36px form/page tier). */
export const wsBtnPrimary = `${wsBtnShared} h-9 px-3.5 bg-[var(--um-cta)] text-[var(--um-cta-foreground)] hover:bg-[var(--um-cta-hover)] shadow-[var(--um-shadow-card)]`;

/** Primary ink CTA button (32px toolbar tier). */
export const wsBtnPrimarySm = `${wsBtnShared} h-8 px-3 bg-[var(--um-cta)] text-[var(--um-cta-foreground)] hover:bg-[var(--um-cta-hover)]`;

/** Secondary bordered paper button (36px form/page tier). */
export const wsBtnSecondary = `${wsBtnShared} h-9 px-3 border border-[var(--um-border-strong)] bg-[var(--um-surface)] text-[var(--um-ink)] hover:bg-[var(--um-row-hover)]`;

/** Secondary bordered paper button (32px toolbar tier). */
export const wsBtnSecondarySm = `${wsBtnShared} h-8 px-2.5 border border-[var(--um-border-strong)] bg-[var(--um-surface)] text-[var(--um-ink)] hover:bg-[var(--um-row-hover)]`;

/** Quiet ghost action button (32px toolbar/inline tier). */
export const wsBtnQuiet = `${wsBtnShared} h-8 px-2.5 text-[var(--um-ink-secondary)] hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)]`;

/** Destructive solid danger button (36px form/modal tier). */
export const wsBtnDanger = `${wsBtnShared} h-9 px-3.5 bg-[var(--um-danger-strong)] text-[var(--um-cta-foreground)] hover:bg-[var(--um-danger-strong-hover)]`;

/** Destructive subtle outline button (32px toolbar/inline tier). */
export const wsBtnDangerOutline = `${wsBtnShared} h-8 px-2.5 border border-[var(--um-danger-border)] bg-[var(--um-surface)] text-[var(--um-danger-text)] hover:bg-[var(--um-danger-fill-soft)]`;

/** Icon-only toolbar button (32px desktop, 44px touch target on coarse pointers). */
export const wsIconBtn =
  "inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-[var(--um-radius-md)] text-[var(--um-ink-secondary)] transition-colors ws-press hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)] disabled:pointer-events-none disabled:opacity-50 [@media(hover:none)]:min-h-11 [@media(hover:none)]:min-w-11";

/** Primary form text input (36px tier). */
export const wsInput =
  "h-9 w-full rounded-[var(--um-radius-md)] border border-[var(--um-border-strong)] bg-[var(--um-surface)] px-3 text-[13px] text-[var(--um-ink)] placeholder:text-[var(--um-ink-muted)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)] disabled:cursor-not-allowed disabled:opacity-50";

/** Toolbar/inline text input (32px tier). */
export const wsInputSm =
  "h-8 rounded-[var(--um-radius-md)] border border-[var(--um-border-strong)] bg-[var(--um-surface)] px-2.5 text-[13px] text-[var(--um-ink)] placeholder:text-[var(--um-ink-muted)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)] disabled:cursor-not-allowed disabled:opacity-50";

/** Native select control (36px form tier, paired with `.ws-select` single-chevron rule). */
export const wsSelect =
  "ws-select h-9 w-full rounded-[var(--um-radius-md)] border border-[var(--um-border-strong)] bg-[var(--um-surface)] pl-3 pr-8 text-[13px] text-[var(--um-ink)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)] disabled:cursor-not-allowed disabled:opacity-50";

/** Native select control (32px toolbar tier, paired with `.ws-select` single-chevron rule). */
export const wsSelectSm =
  "ws-select h-8 rounded-[var(--um-radius-md)] border border-[var(--um-border-strong)] bg-[var(--um-surface)] pl-2.5 pr-8 text-[12.5px] text-[var(--um-ink)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)] disabled:cursor-not-allowed disabled:opacity-50";

/** Elevated dialog surface (tier 3 modal shadow). */
export const wsDialogContent =
  "rounded-[var(--um-radius-lg)] border border-[var(--um-border)] bg-[var(--um-surface)] text-[var(--um-ink)] shadow-[var(--ws-elev-modal)]";

/** Elevated popover / dropdown surface (tier 1 popover shadow). */
export const wsPopoverContent =
  "rounded-[var(--um-radius-md)] border border-[var(--um-border)] bg-[var(--um-surface)] text-[var(--um-ink)] shadow-[var(--ws-elev-popover)]";

/** Elevated side-drawer surface (tier 2 drawer shadow). */
export const wsDrawerContent =
  "border-[var(--um-border)] bg-[var(--um-surface)] text-[var(--um-ink)] shadow-[var(--ws-elev-drawer)]";

/** L2 dense app toolbar (48px desktop header strip). */
export const wsToolbar =
  "flex h-12 shrink-0 items-center gap-2 border-b border-[var(--um-border)] bg-[var(--um-surface)] px-3";

/** Semantic status badges (dual-channel ready, >= 11.5px readable floor, tabular numerals). */
export const wsBadgeNeutral =
  "inline-flex items-center gap-1 rounded-[var(--um-radius-sm)] border border-[var(--um-border)] bg-[var(--um-surface-muted)] px-1.5 py-0.5 text-[11.5px] font-medium leading-4 text-[var(--um-ink-secondary)] tabular-nums";
export const wsBadgeSuccess =
  "inline-flex items-center gap-1 rounded-[var(--um-radius-sm)] border border-[var(--um-success-border)] bg-[var(--um-success-fill)] px-1.5 py-0.5 text-[11.5px] font-medium leading-4 text-[var(--um-success-text)] tabular-nums";
export const wsBadgeWarning =
  "inline-flex items-center gap-1 rounded-[var(--um-radius-sm)] border border-[var(--um-warning-border)] bg-[var(--um-warning-fill)] px-1.5 py-0.5 text-[11.5px] font-medium leading-4 text-[var(--um-warning-text)] tabular-nums";
export const wsBadgeDanger =
  "inline-flex items-center gap-1 rounded-[var(--um-radius-sm)] border border-[var(--um-danger-border)] bg-[var(--um-danger-fill)] px-1.5 py-0.5 text-[11.5px] font-medium leading-4 text-[var(--um-danger-text)] tabular-nums";

/** Static non-pulsing skeleton block (unified `.um-skeleton-fade`). */
export const wsSkeleton = "um-skeleton-block um-skeleton-fade";
