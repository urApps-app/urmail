import { formatH23DateTime } from "@/lib/format-h23";
import { localZone, taskDeadline } from "./deadline";
import { WorkspaceUIActions } from "@/features/workspace/ui-actions";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Mail } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
import {
  mailReadEntryPath,
  POPOUT_BLOCKED_READ_KEY,
  useMailEntry,
} from "@/features/workspace/popout-entry";
import {
  wsBadgeNeutral,
  wsBtnPrimary,
  wsBtnSecondary,
  wsDrawerContent,
  wsInput,
  wsPopoverContent,
} from "@/features/workspace/components/vellum";
import type {
  TaskPriority,
  TaskScopeType,
  TaskStatus,
  WorkspaceTask,
} from "./types";

const DRAWER_LABEL = "text-xs font-medium text-[var(--um-ink-secondary)]";
const DRAWER_INPUT = cn(wsInput, "shadow-none");
const DRAWER_SELECT = cn(
  wsInput,
  "flex items-center justify-between shadow-none",
);

import { ScopeField, useScopeOptions, useTaskMembers } from "../scope-field";
export interface TaskFormValues {
  scope_id?: number;
  assignee_mailbox_id?: number;
  dueChanged?: boolean;
  assigneeChanged?: boolean;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  due_at?: string;
  due_date?: string;
  due_timezone?: string;
  assignee_email: string;
  scope_type: TaskScopeType;
  source_folder?: string | null;
  source_message_uid?: number | null;
  source_subject?: string | null;
}

export interface TaskDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  editingTask: WorkspaceTask | null;
  initialPrefill?: Partial<TaskFormValues> | null;
  saving?: boolean;
  linkError?: string | null;
  onRetryLink?: () => void;
  onSubmit: (values: TaskFormValues) => Promise<void> | void;
}

export type TaskDialogProps = TaskDrawerProps;

const zones =
  (
    Intl as typeof Intl & { supportedValuesOf?: (arg: "timeZone") => string[] }
  ).supportedValuesOf?.("timeZone") ?? [];

export function TaskDrawer({
  open,
  onOpenChange,
  editingTask,
  initialPrefill,
  saving = false,
  linkError = null,
  onRetryLink,
  onSubmit,
}: TaskDrawerProps) {
  const { t } = useTranslation();
  const { openRead } = useMailEntry();

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [status, setStatus] = useState<TaskStatus>("todo");
  const [priority, setPriority] = useState<TaskPriority>("medium");
  const [zone, setZone] = useState(localZone);
  const [convert, setConvert] = useState(false);
  const precise = !!editingTask?.due_at && !editingTask.due_date;
  const [dueAt, setDueAt] = useState("");
  const [assigneeEmail, setAssigneeEmail] = useState("");
  const [scopeId, setScopeId] = useState<number>();
  const [assigneeChanged, setAssigneeChanged] = useState(false);
  const { data: options } = useScopeOptions("tasks", open);
  const [scopeType, setScopeType] = useState<TaskScopeType>("personal");
  const members = useTaskMembers(
    open && scopeType !== "personal",
    scopeType,
    scopeId,
    assigneeChanged ? assigneeEmail : undefined,
  );
  const canChangeScope = !editingTask || !!editingTask.can_change_scope;
  const choices = [
    ...(members.data?.members ?? []).map((m) => ({
      id: m.mailbox_id,
      email: m.email || m.address || "",
    })),
    ...(options?.address
      ? [{ id: options.mailbox_id, email: options.address }]
      : []),
  ].filter(
    (m, i, all) => m.email && all.findIndex((other) => other.id === m.id) === i,
  );
  const [sourceSubject, setSourceSubject] = useState<string | null>(null);
  const [sourceFolder, setSourceFolder] = useState<string | null>(null);
  const [sourceMessageUid, setSourceMessageUid] = useState<number | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setValidationError(null);
    setZone(
      editingTask?.due_timezone || initialPrefill?.due_timezone || localZone(),
    );
    setConvert(false);
    setScopeId(editingTask?.scope_id ?? initialPrefill?.scope_id ?? undefined);
    setAssigneeChanged(!editingTask);
    if (editingTask) {
      setTitle(editingTask.title);
      setDescription(editingTask.description ?? "");
      setStatus(editingTask.status);
      setPriority(editingTask.priority);
      setDueAt(taskDeadline(editingTask).date);
      setAssigneeEmail(editingTask.assignee_email ?? "");
      setScopeType(editingTask.scope_type);
      setSourceSubject(editingTask.source_subject ?? null);
      setSourceFolder(editingTask.source_folder ?? null);
      setSourceMessageUid(editingTask.source_message_uid ?? null);
    } else {
      setTitle(initialPrefill?.title ?? "");
      setDescription(initialPrefill?.description ?? "");
      setStatus(initialPrefill?.status ?? "todo");
      setPriority(initialPrefill?.priority ?? "medium");
      setDueAt(
        initialPrefill?.due_date ?? initialPrefill?.due_at?.slice(0, 10) ?? "",
      );
      setAssigneeEmail(initialPrefill?.assignee_email ?? "");
      setScopeType(initialPrefill?.scope_type ?? "personal");
      setSourceSubject(initialPrefill?.source_subject ?? null);
      setSourceFolder(initialPrefill?.source_folder ?? null);
      setSourceMessageUid(initialPrefill?.source_message_uid ?? null);
    }
  }, [open, editingTask, initialPrefill]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = title.trim();
    if (!trimmed) {
      setValidationError(t("workspace.tasks.validation.title_required"));
      return;
    }
    setValidationError(null);
    const id = assigneeChanged
      ? choices.find(
          (m) => m.email.toLowerCase() === assigneeEmail.trim().toLowerCase(),
        )?.id
      : editingTask?.assignee_mailbox_id;
    if (
      (assigneeChanged && assigneeEmail.trim() && !id) ||
      (id &&
        scopeType === "personal" &&
        options?.mailbox_id &&
        id !== options.mailbox_id)
    ) {
      setValidationError(t("workspace.tasks.validation.invalid_assignee"));
      return;
    }
    const changed = precise
      ? convert
      : dueAt !== (editingTask?.due_date ?? "") ||
        (!!dueAt && zone !== (editingTask?.due_timezone ?? localZone()));
    if (changed && dueAt) {
      try {
        new Intl.DateTimeFormat("en", { timeZone: zone });
      } catch {
        setValidationError(t("workspace.tasks.invalid_deadline"));
        return;
      }
    }
    await onSubmit({
      scope_id: scopeId,
      assignee_mailbox_id: id ?? undefined,
      assigneeChanged,
      dueChanged: changed,
      title: trimmed,
      description: description.trim(),
      status,
      priority,
      due_date: dueAt || undefined,
      due_timezone: dueAt ? zone : undefined,
      assignee_email: assigneeEmail.trim(),
      scope_type: scopeType,
      source_folder: sourceFolder,
      source_message_uid: sourceMessageUid,
      source_subject: sourceSubject,
    });
  };

  const isEdit = Boolean(editingTask);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        data-testid="task-dialog"
        className={cn(
          wsDrawerContent,
          "flex h-full w-[min(100vw,420px)] max-w-[420px] flex-col gap-0 overflow-hidden p-0 sm:max-w-[420px]",
        )}
      >
        <SheetHeader className="space-y-1 border-b border-[var(--um-border)] px-6 pb-4 pt-5 pr-12 text-left">
          <SheetTitle className="text-[17px] font-semibold leading-snug tracking-[-0.015em] text-[var(--um-ink-emphasis)]">
            {linkError
              ? t("workspace.tasks.dialog.missing_title")
              : isEdit
                ? t("workspace.tasks.dialog.edit_title")
                : t("workspace.tasks.dialog.create_title")}
          </SheetTitle>
          <SheetDescription className="text-[13px] text-[var(--um-ink-secondary)]">
            {linkError
              ? t("workspace.tasks.dialog.missing_body")
              : isEdit
                ? t("workspace.tasks.dialog.edit_desc")
                : t("workspace.tasks.dialog.create_desc")}
          </SheetDescription>
        </SheetHeader>
        {linkError ? (
          <div className="flex flex-1 flex-col gap-4 px-6 py-5">
            <p
              role="alert"
              data-testid="task-dialog-error"
              className="text-[13px] text-[var(--um-danger-text)]"
            >
              {t("workspace.tasks.dialog.missing_body")}
            </p>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                data-testid="task-dialog-retry"
                onClick={onRetryLink}
                className={wsBtnPrimary}
              >
                {t("workspace.tasks.dialog.retry")}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
                className={wsBtnSecondary}
              >
                {t("action.close")}
              </Button>
            </div>
          </div>
        ) : (
          <>
            <form
              onSubmit={(e) => void handleSubmit(e)}
              className="flex min-h-0 flex-1 flex-col"
            >
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-5">
                {sourceSubject && (
                  <div
                    data-testid="task-dialog-source-badge"
                    className="flex items-center gap-2 rounded-[var(--um-radius-md)] border border-[var(--um-border)] bg-[var(--um-surface-subtle)] px-3 py-2 text-xs"
                  >
                    <Mail className="h-3.5 w-3.5 shrink-0 text-[var(--um-ink-muted)]" />
                    <span className="shrink-0 text-[var(--um-ink-muted)]">
                      {t("workspace.tasks.source_email_label")}:
                    </span>
                    {canChangeScope && sourceFolder && sourceMessageUid ? (
                      <a
                        href={mailReadEntryPath(sourceFolder, sourceMessageUid)}
                        onClick={(event) => {
                          if (
                            openRead(event, sourceFolder, sourceMessageUid) ===
                            "blocked"
                          ) {
                            toast({
                              title: t(POPOUT_BLOCKED_READ_KEY, {
                                defaultValue:
                                  "Allow pop-up windows to open mail in a new window",
                              }),
                              variant: "warning",
                            });
                          }
                        }}
                        className={cn(
                          wsBadgeNeutral,
                          "ws-press max-w-[240px] truncate transition-colors hover:border-[var(--um-border-strong)] hover:bg-[var(--um-surface)] hover:text-[var(--um-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]",
                        )}
                      >
                        <span className="truncate">{sourceSubject}</span>
                      </a>
                    ) : (
                      <span
                        className={cn(wsBadgeNeutral, "max-w-[240px] truncate")}
                      >
                        <span className="truncate">{sourceSubject}</span>
                      </span>
                    )}
                  </div>
                )}

                <div className="space-y-1.5">
                  <Label htmlFor="task-title-input" className={DRAWER_LABEL}>
                    {t("workspace.tasks.field.title")}
                  </Label>
                  <Input
                    id="task-title-input"
                    data-testid="task-title-input"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder={t("workspace.tasks.field.title_placeholder")}
                    autoFocus
                    className={DRAWER_INPUT}
                  />
                  {validationError && (
                    <p className="text-xs text-[var(--um-danger-text)]">
                      {validationError}
                    </p>
                  )}
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <Label
                      htmlFor="task-description-input"
                      className={DRAWER_LABEL}
                    >
                      {t("workspace.tasks.field.description")}
                    </Label>
                  </div>
                  <Textarea
                    id="task-description-input"
                    data-testid="task-description-input"
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    rows={3}
                    placeholder={t(
                      "workspace.tasks.field.description_placeholder",
                    )}
                    className={cn(
                      DRAWER_INPUT,
                      "h-auto min-h-[84px] py-2 leading-relaxed",
                    )}
                  />
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label className={DRAWER_LABEL}>
                      {t("workspace.tasks.field.status")}
                    </Label>
                    <Select
                      value={status}
                      onValueChange={(v) => setStatus(v as TaskStatus)}
                    >
                      <SelectTrigger
                        data-testid="task-status-select"
                        className={DRAWER_SELECT}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className={wsPopoverContent}>
                        <SelectItem value="todo">
                          {t("workspace.tasks.status.todo")}
                        </SelectItem>
                        <SelectItem value="in_progress">
                          {t("workspace.tasks.status.in_progress")}
                        </SelectItem>
                        <SelectItem value="done">
                          {t("workspace.tasks.status.done")}
                        </SelectItem>
                        <SelectItem value="archived">
                          {t("workspace.tasks.status.archived")}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1.5">
                    <Label className={DRAWER_LABEL}>
                      {t("workspace.tasks.field.priority")}
                    </Label>
                    <Select
                      value={priority}
                      onValueChange={(v) => setPriority(v as TaskPriority)}
                    >
                      <SelectTrigger
                        data-testid="task-priority-select"
                        className={DRAWER_SELECT}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className={wsPopoverContent}>
                        <SelectItem value="low">
                          {t("workspace.tasks.priority.low")}
                        </SelectItem>
                        <SelectItem value="medium">
                          {t("workspace.tasks.priority.medium")}
                        </SelectItem>
                        <SelectItem value="high">
                          {t("workspace.tasks.priority.high")}
                        </SelectItem>
                        <SelectItem value="urgent">
                          {t("workspace.tasks.priority.urgent")}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="task-due-input" className={DRAWER_LABEL}>
                      {t("workspace.tasks.field.due_date")}
                    </Label>
                    {precise && (
                      <>
                        <p className="text-xs text-[var(--um-ink-secondary)]">
                          {t("workspace.tasks.exact_deadline")} ·{" "}
                          {formatH23DateTime(editingTask!.due_at!)} (
                          {localZone()})
                        </p>
                        <label className="flex items-center gap-2 text-xs">
                          <input
                            type="checkbox"
                            checked={convert}
                            onChange={(event) =>
                              setConvert(event.target.checked)
                            }
                          />
                          {t("workspace.tasks.convert_deadline")}
                        </label>
                      </>
                    )}
                    <Input
                      id="task-due-input"
                      data-testid="task-due-input"
                      type="date"
                      disabled={precise && !convert}
                      value={dueAt}
                      onChange={(e) => setDueAt(e.target.value)}
                      className={cn(DRAWER_INPUT, "tabular-nums")}
                    />
                    {!!dueAt && (!precise || convert) && (
                      <>
                        <Label
                          htmlFor="task-zone-input"
                          className={DRAWER_LABEL}
                        >
                          {t("workspace.tasks.deadline_zone")}
                        </Label>
                        <Input
                          id="task-zone-input"
                          className={DRAWER_INPUT}
                          list="task-zone-options"
                          value={zone}
                          onChange={(event) =>
                            setZone(event.target.value.trim())
                          }
                          required
                        />
                        <datalist id="task-zone-options">
                          {[...new Set(["UTC", localZone(), ...zones])].map(
                            (item) => (
                              <option key={item} value={item} />
                            ),
                          )}
                        </datalist>
                      </>
                    )}
                    {precise && convert && (
                      <p
                        role="status"
                        className="text-xs text-[var(--um-ink-secondary)]"
                      >
                        {dueAt
                          ? t("workspace.tasks.deadline_preview", {
                              zone,
                              date: dueAt,
                            })
                          : t("workspace.tasks.deadline_remove")}
                      </p>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <Label className={DRAWER_LABEL}>
                      {t("workspace.tasks.field.scope")}
                    </Label>
                    <Select
                      value={scopeType}
                      disabled={!canChangeScope}
                      onValueChange={(v) => {
                        setScopeType(v as TaskScopeType);
                        setScopeId(undefined);
                      }}
                    >
                      <SelectTrigger
                        data-testid="task-scope-select"
                        className={DRAWER_SELECT}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className={wsPopoverContent}>
                        <SelectItem value="personal">
                          {t("workspace.tasks.scope.personal")}
                        </SelectItem>
                        <SelectItem value="department">
                          {t("workspace.tasks.scope.department")}
                        </SelectItem>
                        <SelectItem value="group">
                          {t("workspace.tasks.scope.group")}
                        </SelectItem>
                        <SelectItem value="team">
                          {t("workspace.tasks.scope.team")}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <ScopeField
                    kind={scopeType}
                    options={options?.scopes}
                    value={scopeId}
                    onChange={setScopeId}
                    disabled={!canChangeScope}
                  />
                  {sourceSubject && scopeType !== "personal" && (
                    <p className="text-xs">
                      {t("workspace.tasks.scope.source_hint")}
                    </p>
                  )}
                  <Label htmlFor="task-assignee-input" className={DRAWER_LABEL}>
                    {t("workspace.tasks.field.assignee")}
                  </Label>
                  <Input
                    id="task-assignee-input"
                    data-testid="task-assignee-input"
                    type="text"
                    list="task-members"
                    value={assigneeEmail}
                    onChange={(e) => {
                      setAssigneeChanged(true);
                      setAssigneeEmail(e.target.value);
                    }}
                    placeholder={t(
                      "workspace.tasks.field.assignee_placeholder",
                    )}
                    className={DRAWER_INPUT}
                  />
                  <datalist id="task-members">
                    {choices.map((m) => (
                      <option key={m.id} value={m.email} />
                    ))}
                  </datalist>
                </div>
              </div>
              {isEdit && editingTask && (
                <div className="px-6 pb-3 empty:hidden">
                  <WorkspaceUIActions
                    point="tasks.item.detail"
                    display="panel"
                    context={{ task_id: editingTask.id }}
                  />
                </div>
              )}

              <div className="flex flex-row flex-wrap items-center justify-between gap-2 border-t border-[var(--um-border)] bg-[var(--um-surface-subtle)] px-6 py-3.5">
                {isEdit && editingTask ? (
                  <WorkspaceUIActions
                    point="tasks.item.actions"
                    context={{ task_id: editingTask.id }}
                  />
                ) : (
                  <span />
                )}
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => onOpenChange(false)}
                    disabled={saving}
                    className={wsBtnSecondary}
                  >
                    {t("action.cancel")}
                  </Button>
                  <Button
                    type="submit"
                    data-testid="task-dialog-submit"
                    disabled={saving}
                    className={wsBtnPrimary}
                  >
                    {saving
                      ? t("action.saving")
                      : isEdit
                        ? t("action.save")
                        : t("workspace.tasks.action.create")}
                  </Button>
                </div>
              </div>
            </form>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

export const TaskDialog = TaskDrawer;
