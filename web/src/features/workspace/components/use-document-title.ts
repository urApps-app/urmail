import { useEffect } from "react";

const TITLE_SEPARATOR = " · ";
const DEFAULT_BRAND = "urMail";

export interface UseDocumentTitleOptions {
  /** Optional brand suffix; when omitted, preserves the existing ` · <brand>` suffix. */
  brandName?: string;
}

export function formatDocumentTitle(
  title: string,
  brandName?: string,
  currentTitle?: string,
): string {
  const cleanTitle = title.trim();
  if (!cleanTitle) return currentTitle ?? "";

  const explicitBrand = brandName?.trim();
  if (explicitBrand) {
    return `${cleanTitle}${TITLE_SEPARATOR}${explicitBrand}`;
  }

  const existing = currentTitle?.trim() ?? "";
  const sepIdx = existing.lastIndexOf(TITLE_SEPARATOR);
  const inferredBrand =
    sepIdx >= 0
      ? existing.slice(sepIdx + TITLE_SEPARATOR.length).trim()
      : DEFAULT_BRAND;

  return `${cleanTitle}${TITLE_SEPARATOR}${inferredBrand || DEFAULT_BRAND}`;
}

/**
 * Updates `document.title` for the active workspace route and cleanly restores
 * the previous title on unmount when no newer route has already replaced it.
 */
export function useDocumentTitle(
  title: string | null | undefined,
  options?: UseDocumentTitleOptions,
): void {
  const brandName = options?.brandName;

  useEffect(() => {
    if (typeof document === "undefined") return;
    const trimmed = title?.trim();
    if (!trimmed) return;

    const previousTitle = document.title;
    const nextTitle = formatDocumentTitle(trimmed, brandName, previousTitle);
    document.title = nextTitle;

    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        document.title = nextTitle;
      }
    });

    return () => {
      cancelled = true;
      if (document.title === nextTitle) {
        document.title = previousTitle;
      }
    };
  }, [title, brandName]);
}
