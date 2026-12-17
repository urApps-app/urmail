import { formatH23DateTime } from "@/lib/format-h23";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Sparkles } from "lucide-react";
import { request } from "@/lib/api/client";
import { useApiErrorMessage } from "@/lib/api/use-api-error-message";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { PluginVisibilityPanel } from "./plugin-visibility-panel";

const api = "/api/v1/workspace/ai";

export type WorkspaceAIPolicy = {
  task: string;
  app: string;
  providers: string[] | null;
};

type Budget = { calls: number; tokens: number; cost_micros: number };
type Audit = {
  operation_id: string;
  task_type: string;
  app_id: string;
  status: string;
  locality: string;
  payer: string;
  actual_tokens: number;
  actual_cost_micros: number;
  created_at: number;
};

export function WorkspaceAIAdminPanel({
  canWrite,
  refreshKey = 0,
  onPoliciesChange,
}: {
  canWrite: boolean;
  refreshKey?: number;
  onPoliciesChange?: (policies: WorkspaceAIPolicy[]) => void;
}) {
  const { t } = useTranslation();
  const explain = useApiErrorMessage();
  const [policies, setPolicies] = useState<WorkspaceAIPolicy[]>([]);
  const [scopeTask, setScopeTask] = useState<string | null>(null);
  const [budgetOpen, setBudgetOpen] = useState(false);
  const [mailbox, setMailbox] = useState("0");
  const [budget, setBudget] = useState<Budget>();
  const [audit, setAudit] = useState<Audit[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const ac = new AbortController();
    request<{ policies: WorkspaceAIPolicy[] }>(api + "/policy", {
      signal: ac.signal,
    })
      .then((v) => {
        if (!ac.signal.aborted) {
          const list = Array.isArray(v.policies) ? v.policies : [];
          setPolicies(list);
          onPoliciesChange?.(list);
        }
      })
      .catch((e) => {
        if (!ac.signal.aborted) setError(explain(e));
      });
    return () => ac.abort();
  }, [revision, refreshKey, explain, onPoliciesChange]);

  useEffect(() => {
    setBudget(undefined);
    setAudit([]);
    setNotice("");
  }, [mailbox]);

  const mailboxIsValid =
    /^(0|[1-9]\d*)$/.test(mailbox) && Number.isSafeInteger(Number(mailbox));

  const boundCount = useMemo(
    () => policies.filter((p) => Boolean(p.app)).length,
    [policies],
  );

  const availableProviders = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of policies) {
      for (const id of p.providers || []) {
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    return Array.from(counts.entries()).map(([id, supportedCount]) => ({
      id,
      supportedCount,
      allBound: policies
        .filter((p) => (p.providers || []).includes(id))
        .every((p) => p.app === id),
    }));
  }, [policies]);

  async function operate(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  }

  async function updateTaskProvider(task: string, nextApp: string) {
    await operate(async () => {
      await request(api + "/policy/" + task, {
        method: "PUT",
        body: { app: nextApp },
      });
      setRevision((x) => x + 1);
      setNotice(t("workspace.ai.saved"));
    });
  }

  async function bindAllForProvider(providerId: string) {
    const targets = policies.filter(
      (p) => (p.providers || []).includes(providerId) && p.app !== providerId,
    );
    if (targets.length === 0) return;
    await operate(async () => {
      for (const item of targets) {
        await request(api + "/policy/" + item.task, {
          method: "PUT",
          body: { app: providerId },
        });
      }
      setRevision((x) => x + 1);
      setNotice(t("workspace.ai.saved"));
    });
  }

  async function disableAllTasks() {
    const targets = policies.filter((p) => Boolean(p.app));
    if (targets.length === 0) return;
    await operate(async () => {
      for (const item of targets) {
        await request(api + "/policy/" + item.task, {
          method: "PUT",
          body: { app: "" },
        });
      }
      setRevision((x) => x + 1);
      setNotice(t("workspace.ai.saved"));
    });
  }

  async function loadBudget() {
    if (!mailboxIsValid) return;
    await operate(async () => {
      const [values, history] = await Promise.all([
        request<Budget>(api + "/budgets/" + mailbox),
        mailbox === "0"
          ? Promise.resolve({ operations: [] })
          : request<{ operations: Audit[] | null }>(api + "/audit/" + mailbox),
      ]);
      setBudget({
        calls: values.calls,
        tokens: values.tokens,
        cost_micros: values.cost_micros,
      });
      setAudit(history.operations || []);
    });
  }

  return (
    <Card id="workspace-ai-policy-panel">
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2 text-base">
              <Sparkles className="h-4 w-4 text-primary" aria-hidden="true" />
              <span>{t("workspace.ai.admin")}</span>
              {policies.length > 0 && (
                <Badge variant={boundCount > 0 ? "default" : "secondary"}>
                  {t("workspace.ai.admin_bound_summary", {
                    bound: boundCount,
                    total: policies.length,
                  })}
                </Badge>
              )}
            </CardTitle>
            <CardDescription>{t("workspace.ai.admin_desc")}</CardDescription>
          </div>
          {canWrite && (availableProviders.length > 0 || boundCount > 0) && (
            <div className="flex flex-wrap items-center gap-2">
              {availableProviders
                .filter((p) => !p.allBound)
                .map((p) => (
                  <Button
                    key={p.id}
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void bindAllForProvider(p.id)}
                  >
                    {t("workspace.ai.admin_bind_all", { app: p.id })}
                  </Button>
                ))}
              {boundCount > 0 && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void disableAllTasks()}
                >
                  {t("workspace.ai.admin_disable_all")}
                </Button>
              )}
            </div>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        {policies.length > 0 && (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {policies.map((p) => {
              const taskKey = p.task.split("@")[0];
              const options = Array.from(
                new Set([...(p.providers || []), ...(p.app ? [p.app] : [])]),
              );
              const scopeOpen = scopeTask === p.task;
              return (
                <div
                  key={p.task}
                  className="rounded-md border bg-card p-3 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">
                      {t("workspace.ai." + taskKey)}
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant={scopeOpen ? "secondary" : "ghost"}
                      className="h-7 px-2 text-xs"
                      onClick={() => setScopeTask(scopeOpen ? null : p.task)}
                    >
                      {t("workspace.ai.admin_scope")}
                    </Button>
                  </div>
                  <select
                    aria-label={`${t("workspace.ai." + taskKey)} ${t("workspace.ai.provider")}`}
                    className="flex h-8 w-full rounded-md border border-input bg-background px-2.5 text-xs focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
                    value={p.app || ""}
                    disabled={busy || !canWrite}
                    onChange={(e) =>
                      void updateTaskProvider(p.task, e.target.value)
                    }
                  >
                    <option value="">{t("workspace.ai.off")}</option>
                    {options.map((id) => (
                      <option key={id} value={id}>
                        {id}
                      </option>
                    ))}
                  </select>
                </div>
              );
            })}
          </div>
        )}

        {scopeTask && (
          <div className="rounded-md border bg-muted/20 p-3">
            <PluginVisibilityPanel
              key={scopeTask}
              pluginId={scopeTask}
              pluginName={t("workspace.ai." + scopeTask.split("@")[0])}
              policyEndpoint={api + "/scope/" + scopeTask}
              canWrite={canWrite}
            />
          </div>
        )}

        <details
          className="rounded-md border px-3 py-2"
          open={budgetOpen}
          onToggle={(e) => setBudgetOpen(e.currentTarget.open)}
        >
          <summary className="cursor-pointer font-medium text-xs text-muted-foreground select-none">
            {t("workspace.ai.admin_budget_section")}
          </summary>
          {budgetOpen && (
            <div className="space-y-3 pt-3">
              <div className="flex flex-wrap items-end gap-2">
                <label className="space-y-1 text-xs">
                  <span className="block text-muted-foreground">
                    {t("workspace.ai.budget_mailbox")}
                  </span>
                  <Input
                    type="number"
                    min="0"
                    className="h-8 w-44"
                    value={mailbox}
                    disabled={busy}
                    onChange={(e) => setMailbox(e.target.value)}
                  />
                </label>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy || !mailboxIsValid}
                  onClick={() => void loadBudget()}
                >
                  {t("workspace.ai.load_budget")}
                </Button>
              </div>
              {budget && (
                <div className="space-y-2">
                  <p className="text-xs text-muted-foreground">
                    {t("workspace.ai.budget_help")}
                  </p>
                  <div className="flex flex-wrap items-end gap-2">
                    {(["calls", "tokens", "cost_micros"] as const).map((k) => (
                      <label key={k} className="space-y-1 text-xs">
                        <span className="block text-muted-foreground">
                          {t("workspace.ai." + k)}
                        </span>
                        <Input
                          type="number"
                          min="0"
                          className="h-8 w-36"
                          disabled={busy || !canWrite}
                          value={budget[k]}
                          onChange={(e) =>
                            setBudget({
                              ...budget,
                              [k]: Number(e.target.value),
                            })
                          }
                        />
                      </label>
                    ))}
                    <Button
                      type="button"
                      size="sm"
                      disabled={
                        !canWrite ||
                        busy ||
                        Object.values(budget).some(
                          (x) => !Number.isSafeInteger(x) || x < 0,
                        )
                      }
                      onClick={() =>
                        void operate(async () => {
                          await request(api + "/budgets/" + mailbox, {
                            method: "PUT",
                            body: budget,
                          });
                          setNotice(t("workspace.ai.saved"));
                        })
                      }
                    >
                      {t("workspace.ai.save")}
                    </Button>
                  </div>
                </div>
              )}
              {budget && mailbox !== "0" && (
                <div className="space-y-1">
                  <p className="font-medium text-xs">
                    {t("workspace.ai.audit")}
                  </p>
                  {!audit.length && (
                    <p className="text-xs text-muted-foreground">
                      {t("workspace.ai.no_usage")}
                    </p>
                  )}
                  <ul className="text-xs">
                    {audit.map((op) => (
                      <li className="border-t py-1" key={op.operation_id}>
                        {formatH23DateTime(new Date(op.created_at * 1000))} ·{" "}
                        {t("workspace.ai." + op.task_type.split("@")[0])} ·{" "}
                        {op.app_id} · {t("workspace.ai." + op.locality)} ·{" "}
                        {t("workspace.ai." + op.payer)} ·{" "}
                        {t("workspace.ai." + op.status)} · {op.actual_tokens}{" "}
                        tokens · {op.actual_cost_micros} µ
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </details>

        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="text-xs text-muted-foreground">
            {notice}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
