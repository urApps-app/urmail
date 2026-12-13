import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

export const badgeVariants = cva(
  "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium transition-colors whitespace-nowrap",
  {
    variants: {
      variant: {
        default: "border-transparent bg-primary text-primary-foreground",
        secondary: "border-transparent bg-secondary text-secondary-foreground",
        outline: "border-border bg-transparent text-foreground",
        success:
          "border-[var(--console-status-ok-border,var(--um-success-border))] bg-[var(--console-status-ok-fill,var(--um-success-fill))] text-[var(--console-status-ok-text,var(--um-success-text))]",
        warning:
          "border-[var(--console-status-warn-border,var(--um-warning-border))] bg-[var(--console-status-warn-fill,var(--um-warning-fill))] text-[var(--console-status-warn-text,var(--um-warning-text))]",
        destructive:
          "border-[var(--console-status-danger-border,var(--um-danger-border))] bg-[var(--console-status-danger-fill,var(--um-danger-fill))] text-[var(--console-status-danger-text,var(--um-danger-text))]",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

export interface BadgeProps
  extends
    React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <span className={cn(badgeVariants({ variant }), className)} {...props} />
  );
}
