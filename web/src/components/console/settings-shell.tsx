import type { ComponentType, ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface SettingsShellItem<T extends string = string> {
  id: T;
  label: string;
  icon?: ComponentType<{ className?: string }>;
  badge?: ReactNode;
  hidden?: boolean;
}

interface SettingsShellProps<T extends string = string> {
  items: Array<SettingsShellItem<T>>;
  value: T;
  onChange: (next: T) => void;
  children: ReactNode;
  wide?: boolean;
  ariaLabel?: string;
  className?: string;
}

export function SettingsShell<T extends string = string>({
  items,
  value,
  onChange,
  children,
  wide = false,
  ariaLabel = "Settings sections",
  className,
}: SettingsShellProps<T>) {
  const visible = items.filter((item) => !item.hidden);

  return (
    <div
      className={cn(
        "flex flex-col gap-6 md:flex-row md:items-start md:gap-8",
        className,
      )}
    >
      {visible.length > 0 && (
        <div className="relative min-w-0 md:w-44 md:shrink-0 md:sticky md:top-16">
          <nav
            aria-label={ariaLabel}
            role="tablist"
            className="flex flex-row gap-1 overflow-x-auto pb-1 pr-6 md:pb-0 md:pr-0 md:flex-col md:w-44 md:shrink-0 md:space-y-0.5 md:gap-0 md:overflow-visible"
          >
            {visible.map((item) => {
              const Icon = item.icon;
              const active = item.id === value;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => onChange(item.id)}
                  className={cn(
                    "relative inline-flex min-h-11 md:min-h-0 items-center gap-2.5 rounded-[var(--console-radius-md,6px)] px-3 py-2 text-sm whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:w-full md:justify-start console-press",
                    active
                      ? "bg-accent [&[aria-selected=true]]:bg-[var(--console-nav-active)] text-foreground font-medium before:hidden md:before:block before:absolute before:left-0 before:top-1.5 before:bottom-1.5 before:w-[2.5px] before:rounded-full before:bg-[var(--console-accent,var(--foreground))]"
                      : "text-muted-foreground hover:text-foreground hover:bg-[var(--console-surface-hover,var(--accent))]",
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
                  <span className="truncate">{item.label}</span>
                  {item.badge !== undefined && item.badge !== null && (
                    <span className="ml-auto shrink-0 tabular-nums">
                      {item.badge}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-[var(--console-canvas,var(--background))] to-transparent md:hidden"
          />
        </div>
      )}
      <div
        role="tabpanel"
        className={cn("flex-1 min-w-0", wide ? "max-w-5xl" : "max-w-3xl")}
      >
        {children}
      </div>
    </div>
  );
}
