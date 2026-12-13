/**
 * Vellum Editorial — shared class recipes for the workspace surface.
 *
 * All values resolve to the registered `--um-*` tokens (theme-default.css), so
 * light/dark and style variations follow automatically. Do not add hex colors
 * or `dark:` classes here or in consumers (web/scripts/check-color-tokens.mjs).
 * Brand blue (`--brand-primary`, `--um-brand-*`) is reserved for the unread
 * dot, the 3px reading indicator and focus rings — never use it for buttons,
 * links or counters.
 */

/** Paper card: ivory surface, hairline, quiet shadow. */
export const vellumCard =
  "rounded-xl border border-[var(--um-border)] bg-[var(--um-surface)] shadow-[var(--um-shadow-card)]";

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
  "flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-[13px] text-[var(--um-ink-secondary)] transition-colors hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)]";
export const vellumNavItemActive =
  "bg-[var(--um-nav-active)] font-semibold text-[var(--um-ink)]";

/** Small muted eyebrow above page titles (date, context). */
export const vellumEyebrow =
  "text-xs tracking-[0.02em] text-[var(--um-ink-muted)]";

/** Page title: 26px / 600 / tight tracking. */
export const vellumPageTitle =
  "text-[26px] font-semibold leading-[1.2] tracking-[-0.025em] text-[var(--um-ink)]";

/** Soft status tags. Terracotta = overdue/urgent, amber = attention. */
export const vellumTag =
  "inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] bg-[var(--um-surface-muted)] text-[var(--um-ink-secondary)]";
export const vellumTagTerracotta =
  "inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-medium bg-[var(--um-warning-fill)] text-[var(--um-warning-text)]";
export const vellumTagAmber =
  "inline-flex items-center rounded-md px-1.5 py-0.5 text-[11px] font-medium bg-[var(--um-warning-fill-soft)] text-[var(--um-warning-text-strong)]";

/** Hairline text input on paper ground. */
export const vellumInput =
  "h-[34px] rounded-lg border border-[var(--um-border-strong)] bg-[var(--um-ground)] px-3 text-[13px] text-[var(--um-ink)] placeholder:text-[var(--um-ink-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]";

/** 44px single-line toolbar strip. */
export const vellumToolbar =
  "flex h-11 items-center gap-1 border-b border-[var(--um-border)] bg-[var(--um-ground)] px-2";

/** Capsule control group inside a toolbar. */
export const vellumToolbarGroup =
  "inline-flex items-center gap-0.5 rounded-full border border-[var(--um-border)] p-0.5";

/** Compact list/item card surface. */
export const vellumItemCard =
  "rounded-lg border border-[var(--um-border)] bg-[var(--um-surface)] px-3 py-2.5";

/**
 * Hover/focus reveal for secondary actions. Touch devices keep actions visible
 * (`@media (hover: none)`). Pair with a `group` ancestor.
 */
export const vellumHoverActions =
  "opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100";

/** Icon-only control; expands to 44px touch target when hover is unavailable. */
export const vellumIconButton =
  "inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--um-ink-secondary)] transition-colors hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)] min-h-8 min-w-8 [@media(hover:none)]:min-h-11 [@media(hover:none)]:min-w-11";
