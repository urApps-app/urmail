import { memo, useState, type KeyboardEvent, type PointerEvent } from "react";
import { ChevronDown } from "lucide-react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

export interface TaskStatusOption {
  value: string;
  label: string;
}

interface TaskStatusSelectProps {
  value: string;
  options: TaskStatusOption[];
  onValueChange: (value: string) => void;
  triggerClassName?: string;
  contentClassName?: string;
  testId?: string;
}

/**
 * Compact trigger recipe matching the activated Radix `SelectTrigger` so there
 * is no wide gap between the status label and chevron, and zero layout shift
 * when the real Radix Select mounts on first interaction.
 */
const TRIGGER_BASE =
  "inline-flex h-8 w-auto min-w-0 items-center justify-between gap-1.5 rounded-[var(--um-radius-md)] border border-[var(--um-border)] bg-[var(--um-surface-subtle)] px-2.5 py-0 text-[12px] font-medium text-[var(--um-ink-secondary)] whitespace-nowrap shadow-none transition-colors hover:border-[var(--um-border-strong)] hover:bg-[var(--um-surface)] hover:text-[var(--um-ink)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)] disabled:cursor-not-allowed disabled:opacity-50 [&>span]:line-clamp-1";

const OPEN_KEYS = new Set([" ", "Enter", "ArrowDown", "ArrowUp"]);

/**
 * 长列表（几百行）里每行一个 Radix Select 代价很高：即使关闭，Radix 也会把
 * 全部 SelectItem 渲染进一个游离的 DocumentFragment（React portal 会给它挂
 * 一整套事件监听）。这里在用户第一次点击 / 按键之前只渲染一个外观完全一致的
 * 占位触发器，交互后才换成真正的 Select（并直接展开）。
 */
function TaskStatusSelectImpl({
  value,
  options,
  onValueChange,
  triggerClassName,
  contentClassName,
  testId,
}: TaskStatusSelectProps) {
  const [activated, setActivated] = useState(false);

  if (activated) {
    return (
      <Select defaultOpen value={value} onValueChange={onValueChange}>
        <SelectTrigger
          data-testid={testId}
          className={cn(
            "h-8 w-auto min-w-0 gap-1.5 rounded-[var(--um-radius-md)] border-[var(--um-border)] bg-[var(--um-surface-subtle)] px-2.5 py-0 text-[12px] font-medium text-[var(--um-ink-secondary)] shadow-none hover:border-[var(--um-border-strong)] hover:bg-[var(--um-surface)] hover:text-[var(--um-ink)] focus-visible:ring-[var(--brand-primary)] [&_svg]:h-3.5 [&_svg]:w-3.5",
            triggerClassName,
          )}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent className={contentClassName}>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }

  const current = options.find((option) => option.value === value);
  return (
    <button
      type="button"
      role="combobox"
      aria-expanded="false"
      aria-autocomplete="none"
      aria-haspopup="listbox"
      dir="ltr"
      data-state="closed"
      data-testid={testId}
      className={cn(TRIGGER_BASE, triggerClassName)}
      onPointerDown={(event: PointerEvent<HTMLButtonElement>) => {
        if (event.button !== 0 || event.ctrlKey) return;
        event.preventDefault();
        setActivated(true);
      }}
      onClick={() => setActivated(true)}
      onKeyDown={(event: KeyboardEvent<HTMLButtonElement>) => {
        if (!OPEN_KEYS.has(event.key)) return;
        event.preventDefault();
        setActivated(true);
      }}
    >
      <span style={{ pointerEvents: "none" }}>{current?.label}</span>
      <ChevronDown
        className="h-3.5 w-3.5 shrink-0 opacity-60"
        aria-hidden="true"
      />
    </button>
  );
}

export const TaskStatusSelect = memo(TaskStatusSelectImpl);
