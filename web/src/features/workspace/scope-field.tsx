import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  mailboxRequest,
  getMailboxAddress,
} from "@/features/mailbox/mailbox-api";
import type { DirectoryMember } from "./org-directory-view";

type ScopeOption = { kind: string; id: number; name: string };
export function useScopeOptions(
  app: "tasks" | "note-spaces",
  enabled: boolean,
) {
  return useQuery({
    queryKey: ["workspace", "scope-options", app, getMailboxAddress()],
    enabled,
    queryFn: ({ signal }) =>
      mailboxRequest<{
        scopes: ScopeOption[];
        mailbox_id: number;
        address: string;
      }>(`/api/v1/mailbox/workspace/${app}/scopes`, { signal }),
  });
}
export function useTaskMembers(
  enabled: boolean,
  scope?: string,
  id?: number,
  search?: string,
) {
  const qs = new URLSearchParams();
  if (id && (scope === "department" || scope === "group"))
    qs.set(scope + "_id", String(id));
  if (search) qs.set("q", search);
  return useQuery({
    queryKey: ["workspace", "task-members", getMailboxAddress(), qs.toString()],
    enabled,
    queryFn: ({ signal }) =>
      mailboxRequest<{ members: DirectoryMember[] }>(
        "/api/v1/mailbox/directory/members" + (qs.size ? "?" + qs : ""),
        { signal },
      ),
  });
}

export function ScopeField({
  kind,
  options,
  value,
  onChange,
  disabled,
}: {
  kind: string;
  options?: ScopeOption[];
  value?: number;
  onChange: (value: number | undefined) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  if (kind !== "department" && kind !== "group") return null;
  const choices = (options ?? []).filter((opt) => opt.kind === kind);
  return (
    <label className="grid gap-1 text-sm">
      {t("workspace.tasks.scope." + kind)}
      <select
        required
        disabled={disabled}
        data-testid="scope-id"
        className="w-full rounded-md border border-[var(--um-border)] bg-[var(--um-surface)] px-2 py-2 text-[var(--um-ink)]"
        value={value ?? ""}
        onChange={(event) => onChange(Number(event.target.value) || undefined)}
      >
        <option value="">{t("workspace.tasks.scope.choose")}</option>
        {value && !choices.some((opt) => opt.id === value) && (
          <option disabled value={value}>
            #{value}
          </option>
        )}
        {choices.map((opt) => (
          <option key={opt.id} value={opt.id}>
            {opt.name} · #{opt.id}
          </option>
        ))}
      </select>
    </label>
  );
}
