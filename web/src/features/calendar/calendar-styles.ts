/**
 * Ink & Vellum Studio class recipes for the calendar surface.
 *
 * Consolidated onto Wave 0 `vellum.ts` recipes so Calendar shares the exact
 * 2-tier control heights (`h-8` toolbar / `h-9` form), press feedback
 * (`.ws-press`), popover/modal elevation, and `--um-*` token grammar as the
 * rest of `/workspace`.
 *
 * Calendar colors are user data, so they are only applied as a 2px accent bar
 * and a mixed-in soft fill — never as a saturated block.
 */

import {
  wsBtnDanger,
  wsBtnDangerOutline,
  wsBtnPrimary,
  wsBtnPrimarySm,
  wsBtnQuiet,
  wsBtnSecondary,
  wsBtnSecondarySm,
  wsDialogContent,
  wsIconBtn,
  wsInput,
  wsInputSm,
  wsPopoverContent,
  wsSelect,
} from "@/features/workspace/components/vellum";

/** Soft event fill: the calendar color diluted into the paper surface. */
export function eventSoftBackground(color: string): string {
  return `color-mix(in srgb, ${color} 14%, var(--um-surface))`;
}

/** Slightly stronger fill for hover / selected state. */
export function eventSoftBackgroundStrong(color: string): string {
  return `color-mix(in srgb, ${color} 22%, var(--um-surface))`;
}

/** Ghost toolbar button (text) on toolbar / surface. */
export const calGhostBtn = wsBtnQuiet;

/** Icon-only toolbar button with touch-target expansion. */
export const calIconBtn = `${wsIconBtn} touch-target`;

/** Secondary (hairline-strong, paper) toolbar button (32px tier). */
export const calSecondaryBtn = `${wsBtnSecondarySm} shadow-none`;

/** Secondary (hairline-strong, paper) form/modal button (36px tier). */
export const calSecondaryBtnLg = `${wsBtnSecondary} shadow-none`;

/** Primary solid ink CTA button (32px toolbar tier). */
export const calPrimaryBtn = `${wsBtnPrimarySm} shadow-none`;

/** Primary solid ink CTA button (36px form/modal tier). */
export const calPrimaryBtnLg = wsBtnPrimary;

/** Destructive subtle outline button (32px toolbar/footer tier). */
export const calDangerOutlineBtn = `${wsBtnDangerOutline} shadow-none`;

/** Destructive solid danger button (36px confirm modal tier). */
export const calDangerBtn = wsBtnDanger;

/** Hairline text input (36px form tier). */
export const calInput = `${wsInput} shadow-none`;

/** Compact hairline text input (32px toolbar/inline tier). */
export const calInputSm = `${wsInputSm} shadow-none`;

/** Native select control with single chevron (36px form tier). */
export const calSelect = `${wsSelect} shadow-none`;

/** Popover / menu surface (tier 1 popover shadow + entry animation). */
export const calPopoverContent = `${wsPopoverContent} ws-popover-in`;

/** Dialog surface: vellum paper sheet (tier 3 modal shadow). */
export const calDialogContent = `gap-0 p-0 ${wsDialogContent}`;
export const calDialogHeader =
  "border-b border-[var(--um-border)] px-5 py-4 text-left";
export const calDialogTitle =
  "text-base font-semibold tracking-[-0.015em] text-[var(--um-ink-emphasis)]";
export const calDialogBody = "px-5 py-4";
export const calDialogFooter =
  "border-t border-[var(--um-border)] px-5 py-3 sm:items-center";

/** Field label inside forms. */
export const calLabel = "text-xs font-medium text-[var(--um-ink-secondary)]";

/** Section eyebrow in sidebars. */
export const calSectionTitle =
  "text-[11.5px] font-medium tracking-[0.03em] text-[var(--um-ink-muted)]";
