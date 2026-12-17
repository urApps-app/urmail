import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";

export interface ConsoleTabItem<T extends string = string> {
  id: T;
  label: string;
  icon?: ComponentType<{ className?: string }>;
  count?: number;
  badge?: ReactNode;
  hidden?: boolean;
}

interface ConsoleTabsProps<T extends string = string> {
  tabs: ConsoleTabItem<T>[];
  value: T;
  onChange: (next: T) => void;
  ariaLabel?: string;
  className?: string;
}

export function ConsoleTabs<T extends string = string>({
  tabs,
  value,
  onChange,
  ariaLabel,
  className,
}: ConsoleTabsProps<T>) {
  const { t } = useTranslation();
  const visible = tabs.filter((tab) => !tab.hidden);
  const [focus, setFocus] = useState<T | null>(null);
  const selected = visible.some((tab) => tab.id === value)
    ? value
    : visible[0]?.id;
  const stop = visible.some((tab) => tab.id === focus) ? focus : selected;
  const layoutKey = JSON.stringify(visible.map((tab) => tab.id));
  const navRef = useRef<HTMLElement | null>(null);
  const tabRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map());
  const [indicator, setIndicator] = useState<{
    left: number;
    width: number;
    ready: boolean;
  }>({ left: 0, width: 0, ready: false });

  const measureIndicator = useCallback(() => {
    const activeEl = tabRefs.current.get(value);
    if (!activeEl || activeEl.offsetWidth === 0) {
      setIndicator((prev) =>
        prev.ready ? { left: 0, width: 0, ready: false } : prev,
      );
      return;
    }
    const nextLeft = activeEl.offsetLeft;
    const nextWidth = activeEl.offsetWidth;
    setIndicator((prev) =>
      prev.ready && prev.left === nextLeft && prev.width === nextWidth
        ? prev
        : { left: nextLeft, width: nextWidth, ready: true },
    );
  }, [value]);

  useLayoutEffect(() => {
    measureIndicator();
    const navEl = navRef.current;
    if (!navEl) return;
    let mounted = true;
    const onResize = () => {
      if (!mounted) return;
      measureIndicator();
      const focused = document.activeElement;
      const tab =
        focused instanceof HTMLButtonElement && navEl.contains(focused)
          ? focused
          : tabRefs.current.get(value);
      tab?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    };
    onResize();
    void document.fonts?.ready.then(onResize);
    window.addEventListener("resize", onResize);
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(onResize);
      observer.observe(navEl);
      for (const el of tabRefs.current.values()) if (el) observer.observe(el);
    }
    return () => {
      mounted = false;
      window.removeEventListener("resize", onResize);
      observer?.disconnect();
    };
  }, [measureIndicator, layoutKey, value]);

  if (visible.length === 0) return null;

  return (
    <div
      className={cn(
        "border-b border-[var(--console-border,var(--border))]",
        className,
      )}
    >
      <nav
        ref={navRef}
        className="relative flex items-center gap-1 -mb-px overflow-x-auto"
        aria-label={ariaLabel ?? t("console.tabs_aria")}
        role="tablist"
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget))
            setFocus(null);
        }}
      >
        {visible.map((tab, index) => {
          const Icon = tab.icon;
          const active = tab.id === value;
          return (
            <button
              key={tab.id}
              ref={(el) => {
                if (el) tabRefs.current.set(tab.id, el);
                else tabRefs.current.delete(tab.id);
              }}
              type="button"
              role="tab"
              aria-selected={active}
              tabIndex={tab.id === stop ? 0 : -1}
              onFocus={(event) => {
                setFocus(tab.id);
                event.currentTarget.scrollIntoView?.({
                  inline: "nearest",
                  block: "nearest",
                });
              }}
              onKeyDown={(event) => {
                const n = visible.length;
                const target = (
                  {
                    ArrowRight: (index + 1) % n,
                    ArrowLeft: (index + n - 1) % n,
                    Home: 0,
                    End: n - 1,
                  } as Record<string, number>
                )[event.key];
                if (typeof target !== "number") return;
                event.preventDefault();
                tabRefs.current.get(visible[target].id)?.focus();
              }}
              onClick={() => onChange(tab.id)}
              className={cn(
                "relative inline-flex min-h-11 md:min-h-0 items-center gap-2 px-3 py-2.5 text-sm border-b-2 whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-t-md console-press",
                active
                  ? indicator.ready
                    ? "border-transparent text-foreground font-medium"
                    : "border-foreground text-foreground font-medium"
                  : "border-transparent text-muted-foreground hover:text-foreground hover:border-foreground/25",
              )}
            >
              {Icon && (
                <Icon
                  className={cn(
                    "h-4 w-4 shrink-0 transition-colors",
                    active ? "text-foreground" : "text-muted-foreground",
                  )}
                />
              )}
              <span>{tab.label}</span>
              {typeof tab.count === "number" && (
                <Badge
                  variant="secondary"
                  className={cn(
                    "text-[11px] font-medium px-1.5 py-0 tabular-nums",
                    active
                      ? "bg-foreground/10 text-foreground"
                      : "text-muted-foreground",
                  )}
                >
                  {tab.count}
                </Badge>
              )}
              {tab.badge}
            </button>
          );
        })}
        {indicator.ready && indicator.width > 0 && (
          <span
            aria-hidden="true"
            className="console-tabs-indicator"
            style={{
              left: `${indicator.left}px`,
              width: `${indicator.width}px`,
            }}
          />
        )}
      </nav>
    </div>
  );
}
