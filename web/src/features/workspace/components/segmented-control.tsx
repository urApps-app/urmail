import * as React from "react";
import { cn } from "@/lib/utils";

export interface WorkspaceSegmentedOption<T extends string = string> {
  value: T;
  label: React.ReactNode;
  icon?: React.ReactNode;
  badge?: React.ReactNode;
  disabled?: boolean;
  ariaLabel?: string;
  testId?: string;
}

export interface WorkspaceSegmentedControlProps<T extends string = string> {
  value: T;
  onValueChange: (value: T) => void;
  options: readonly WorkspaceSegmentedOption<T>[];
  size?: "sm" | "md";
  ariaLabel?: string;
  role?: "tablist" | "radiogroup" | "group";
  fullWidth?: boolean;
  className?: string;
  testId?: string;
}

interface IndicatorState {
  left: number;
  width: number;
  ready: boolean;
  animate: boolean;
}

export function WorkspaceSegmentedControl<T extends string = string>({
  value,
  onValueChange,
  options,
  size = "sm",
  ariaLabel,
  role = "radiogroup",
  fullWidth = false,
  className,
  testId,
}: WorkspaceSegmentedControlProps<T>) {
  const trackRef = React.useRef<HTMLDivElement | null>(null);
  const itemRefs = React.useRef<Map<string, HTMLButtonElement>>(new Map());
  const hasMeasuredRef = React.useRef(false);

  const [indicator, setIndicator] = React.useState<IndicatorState>({
    left: 0,
    width: 0,
    ready: false,
    animate: false,
  });

  const measure = React.useCallback(
    (animate: boolean) => {
      const activeEl = itemRefs.current.get(value);
      if (!activeEl) {
        setIndicator((prev) => (prev.ready ? { ...prev, ready: false } : prev));
        return;
      }
      const nextLeft = activeEl.offsetLeft;
      const nextWidth = activeEl.offsetWidth;
      if (nextWidth <= 0) {
        return;
      }
      setIndicator((prev) => {
        if (
          prev.ready &&
          prev.left === nextLeft &&
          prev.width === nextWidth &&
          prev.animate === animate
        ) {
          return prev;
        }
        return {
          left: nextLeft,
          width: nextWidth,
          ready: true,
          animate,
        };
      });
    },
    [value],
  );

  React.useLayoutEffect(() => {
    measure(hasMeasuredRef.current);
    hasMeasuredRef.current = true;
  }, [measure, options, size]);

  React.useEffect(() => {
    const track = trackRef.current;
    if (!track || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      measure(false);
    });
    observer.observe(track);
    return () => observer.disconnect();
  }, [measure]);

  const handleKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    currentIndex: number,
  ) => {
    const enabledIndices = options
      .map((opt, idx) => (opt.disabled ? -1 : idx))
      .filter((idx) => idx >= 0);
    if (enabledIndices.length === 0) return;

    const pos = enabledIndices.indexOf(currentIndex);
    let targetIndex: number | null = null;

    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      targetIndex = enabledIndices[(pos + 1) % enabledIndices.length];
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      targetIndex =
        enabledIndices[
          (pos - 1 + enabledIndices.length) % enabledIndices.length
        ];
    } else if (event.key === "Home") {
      targetIndex = enabledIndices[0];
    } else if (event.key === "End") {
      targetIndex = enabledIndices[enabledIndices.length - 1];
    }

    if (targetIndex === null) return;
    event.preventDefault();
    const nextOption = options[targetIndex];
    if (!nextOption) return;
    itemRefs.current.get(nextOption.value)?.focus();
    if (nextOption.value !== value) {
      onValueChange(nextOption.value);
    }
  };

  const itemRole =
    role === "tablist" ? "tab" : role === "radiogroup" ? "radio" : undefined;

  return (
    <div
      ref={trackRef}
      role={role}
      aria-label={ariaLabel}
      data-testid={testId}
      className={cn(
        "relative inline-flex items-center gap-0.5 rounded-[var(--um-radius-md)] border border-[var(--um-border-subtle)] bg-[var(--ws-seg-track)] p-0.5",
        size === "sm" ? "h-8" : "h-9",
        fullWidth && "flex w-full",
        className,
      )}
    >
      <span
        aria-hidden="true"
        data-testid="segmented-indicator"
        className={cn(
          "pointer-events-none absolute top-0.5 bottom-0.5 left-0 z-0 rounded-[calc(var(--um-radius-md)-2px)] border border-[var(--ws-seg-thumb-border)] bg-[var(--ws-seg-thumb)] shadow-[var(--um-shadow-card)] motion-reduce:transition-none",
          indicator.ready ? "opacity-100" : "opacity-0",
          indicator.animate &&
            "transition-[transform,width] duration-[220ms] ease-[var(--ws-ease-out,cubic-bezier(0.22,1,0.36,1))]",
        )}
        style={{
          transform: `translateX(${indicator.left}px)`,
          width: `${indicator.width}px`,
        }}
      />
      {options.map((option, index) => {
        const isActive = option.value === value;
        const rovingTabIndex = role === "group" ? undefined : isActive ? 0 : -1;

        return (
          <button
            key={option.value}
            ref={(el) => {
              if (el) {
                itemRefs.current.set(option.value, el);
              } else {
                itemRefs.current.delete(option.value);
              }
            }}
            type="button"
            role={itemRole}
            aria-label={option.ariaLabel}
            aria-selected={role === "tablist" ? isActive : undefined}
            aria-checked={role === "radiogroup" ? isActive : undefined}
            aria-pressed={role === "group" ? isActive : undefined}
            tabIndex={rovingTabIndex}
            disabled={option.disabled}
            data-state={isActive ? "active" : "inactive"}
            data-testid={option.testId}
            onClick={() => {
              if (!option.disabled && option.value !== value) {
                onValueChange(option.value);
              }
            }}
            onKeyDown={(event) => handleKeyDown(event, index)}
            className={cn(
              "relative z-10 inline-flex h-full items-center justify-center gap-1.5 rounded-[calc(var(--um-radius-md)-2px)] font-medium whitespace-nowrap transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)] disabled:pointer-events-none disabled:opacity-45",
              size === "sm" ? "px-2.5 text-[12.5px]" : "px-3 text-[13px]",
              fullWidth && "flex-1",
              isActive
                ? "font-semibold text-[var(--um-ink-emphasis)]"
                : "text-[var(--um-ink-secondary)] hover:text-[var(--um-ink)]",
              isActive &&
                !indicator.ready &&
                "border border-[var(--ws-seg-thumb-border)] bg-[var(--ws-seg-thumb)] shadow-[var(--um-shadow-card)]",
            )}
          >
            {option.icon && (
              <span
                className="inline-flex shrink-0 items-center"
                aria-hidden="true"
              >
                {option.icon}
              </span>
            )}
            <span>{option.label}</span>
            {option.badge !== undefined && option.badge !== null && (
              <span
                className={cn(
                  "inline-flex min-w-[18px] items-center justify-center rounded-[var(--um-radius-sm)] px-1 text-[11px] font-medium leading-4 tabular-nums",
                  isActive
                    ? "bg-[var(--um-surface-muted)] text-[var(--um-ink)]"
                    : "bg-[var(--um-surface-inset)] text-[var(--um-ink-secondary)]",
                )}
              >
                {option.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
