import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import {
  deleteAdminPersonalDeclarativeApp,
  getDeclarativePolicy,
  listAdminPersonalDeclarativeApps,
  updateDeclarativePolicy,
} from "./api";
import type { PersonalHTTPPolicy } from "./types";

export function DeclarativePolicyPanel({ canWrite }: { canWrite: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();

  const policyQuery = useQuery({
    queryKey: ["console", "declarative-policy"],
    queryFn: getDeclarativePolicy,
    retry: false,
  });
  const personalQuery = useQuery({
    queryKey: ["console", "declarative-personal-apps"],
    queryFn: listAdminPersonalDeclarativeApps,
    retry: false,
  });

  const [personalEnabled, setPersonalEnabled] = useState(true);
  const [httpPolicy, setHttpPolicy] =
    useState<PersonalHTTPPolicy>("public_https");
  const [allowlistText, setAllowlistText] = useState("");

  useEffect(() => {
    if (!policyQuery.data) return;
    setPersonalEnabled(policyQuery.data.personal_enabled);
    setHttpPolicy(policyQuery.data.personal_http_policy);
    setAllowlistText((policyQuery.data.http_host_allowlist ?? []).join(", "));
  }, [policyQuery.data]);

  const saveMut = useMutation({
    mutationFn: () =>
      updateDeclarativePolicy({
        personal_enabled: personalEnabled,
        personal_http_policy: httpPolicy,
        http_host_allowlist: allowlistText
          .split(/[,\n]+/)
          .map((s) => s.trim())
          .filter(Boolean),
      }),
    onSuccess: async () => {
      toast.success(
        t("declarative_app.policy.saved", {
          defaultValue: "Declarative policy updated.",
        }),
      );
      await qc.invalidateQueries({
        queryKey: ["console", "declarative-policy"],
      });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  const deleteMut = useMutation({
    mutationFn: (id: string) => deleteAdminPersonalDeclarativeApp(id),
    onSuccess: async () => {
      toast.success(
        t("declarative_app.personal.deleted", {
          defaultValue: "Personal app removed.",
        }),
      );
      await qc.invalidateQueries({
        queryKey: ["console", "declarative-personal-apps"],
      });
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : String(err));
    },
  });

  if (policyQuery.isError) return null;

  const personalApps = personalQuery.data ?? [];

  return (
    <section
      className="space-y-4 rounded-lg border p-4"
      data-testid="declarative-policy-panel"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">
            {t("declarative_app.policy.title", {
              defaultValue: "Personal Apps & External HTTP Policy",
            })}
          </h2>
          <p className="text-xs text-muted-foreground">
            {t("declarative_app.policy.subtitle", {
              defaultValue:
                "Control whether members can create private declarative apps and which public HTTPS hosts they may query.",
            })}
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          disabled={!canWrite || saveMut.isPending}
          onClick={() => saveMut.mutate()}
        >
          {t("common.save", { defaultValue: "Save" })}
        </Button>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <label className="flex items-center gap-2 text-xs">
          <input
            type="checkbox"
            checked={personalEnabled}
            disabled={!canWrite}
            onChange={(e) => setPersonalEnabled(e.target.checked)}
          />
          <span>
            {t("declarative_app.policy.personal_enabled", {
              defaultValue: "Allow members to create private declarative apps",
            })}
          </span>
        </label>

        <label className="flex items-center gap-2 text-xs">
          <span className="shrink-0 text-muted-foreground">
            {t("declarative_app.policy.http_mode", {
              defaultValue: "Personal HTTP policy:",
            })}
          </span>
          <select
            className="h-8 rounded-md border bg-background px-2 text-xs"
            value={httpPolicy}
            disabled={!canWrite}
            onChange={(e) =>
              setHttpPolicy(e.target.value as PersonalHTTPPolicy)
            }
          >
            <option value="public_https">
              {t("declarative_app.policy.http_public", {
                defaultValue: "Allow public HTTPS (SSRF protected)",
              })}
            </option>
            <option value="allowlist_only">
              {t("declarative_app.policy.http_allowlist", {
                defaultValue: "Allowlist hosts only",
              })}
            </option>
            <option value="disabled">
              {t("declarative_app.policy.http_disabled", {
                defaultValue: "Disable external HTTP for personal apps",
              })}
            </option>
          </select>
        </label>
      </div>

      {httpPolicy === "allowlist_only" && (
        <div className="space-y-1">
          <label className="text-xs text-muted-foreground">
            {t("declarative_app.policy.allowlist_label", {
              defaultValue:
                "Allowed public HTTPS hostnames (comma-separated, e.g. v1.hitokoto.cn):",
            })}
          </label>
          <Input
            value={allowlistText}
            disabled={!canWrite}
            onChange={(e) => setAllowlistText(e.target.value)}
            placeholder="v1.hitokoto.cn"
            className="font-mono text-xs"
          />
        </div>
      )}

      {personalApps.length > 0 && (
        <div className="space-y-2 border-t pt-3">
          <h3 className="text-xs font-medium text-muted-foreground">
            {t("declarative_app.policy.member_apps", {
              defaultValue: "Member Personal Apps ({{count}})",
              count: personalApps.length,
            })}
          </h3>
          <div className="divide-y rounded-md border text-xs">
            {personalApps.map((app) => (
              <div
                key={app.id}
                className="flex items-center justify-between gap-2 px-3 py-2"
              >
                <div className="min-w-0">
                  <div className="truncate font-medium">
                    {app.manifest?.name || app.id}
                  </div>
                  <div className="font-mono text-[11px] text-muted-foreground">
                    {app.id} · v{app.version}
                  </div>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={!canWrite || deleteMut.isPending}
                  onClick={() => deleteMut.mutate(app.id)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
