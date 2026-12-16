import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { ShieldAlert, ShieldCheck, Globe, Lock } from "lucide-react";
import { useAuth } from "@/app/auth-context";
import { request } from "@/lib/api/client";
import { useApiErrorMessage } from "@/lib/api/use-api-error-message";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Checkbox,
} from "@urmail/ui";

export interface OAuthAuthorizeResult {
  code: string;
  expires_at: string;
}

function buildRedirectUrl(
  redirectUri: string,
  params: Record<string, string>,
): string | null {
  if (!redirectUri) return null;
  try {
    const url = new URL(redirectUri);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    for (const [k, v] of Object.entries(params)) {
      if (v) url.searchParams.set(k, v);
    }
    return url.toString();
  } catch {
    return null;
  }
}

export function ConsoleOAuthAuthorizePage() {
  const { t } = useTranslation();
  const { user, domainScope, allowedDomainIds } = useAuth();
  const errorMessage = useApiErrorMessage();
  const [searchParams] = useSearchParams();

  const clientId = searchParams.get("client_id")?.trim() ?? "";
  // Security-relevant display values (app name, trust tier, domain scope)
  // must never come from the query string: anyone can craft an authorize
  // link with arbitrary client_name/trusted/domain_scope values and spoof a
  // verified, arbitrarily named application. The client is identified by its
  // client_id, the trust badge always renders as unverified (fail-closed
  // until the server supplies client metadata), and the domain scope is the
  // session's own server-issued value. (F-80eca97abf)
  const clientName = clientId;
  const redirectUri = searchParams.get("redirect_uri")?.trim() ?? "";
  const state = searchParams.get("state")?.trim() ?? "";
  const codeChallenge = searchParams.get("code_challenge")?.trim() ?? "";
  const codeChallengeMethod =
    searchParams.get("code_challenge_method")?.trim() || "S256";
  const isVerified = false;
  const requestedDomainScope = domainScope;

  const requestedScopes = useMemo(() => {
    const raw = searchParams.get("scope") ?? "";
    const parts = raw
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    return Array.from(new Set(parts));
  }, [searchParams]);

  const [selectedScopes, setSelectedScopes] = useState<Record<string, boolean>>(
    () => Object.fromEntries(requestedScopes.map((s) => [s, true])),
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<OAuthAuthorizeResult | null>(null);
  const [denied, setDenied] = useState(false);

  const activeScopes = requestedScopes.filter((s) => selectedScopes[s]);

  const handleToggleScope = (scope: string, checked: boolean) => {
    setSelectedScopes((prev) => ({ ...prev, [scope]: checked }));
  };

  const handleApprove = async () => {
    if (!clientId) {
      setError(
        t("oauth.missing_client_id", {
          defaultValue: "缺少 client_id 参数",
        }),
      );
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await request<OAuthAuthorizeResult>(
        "/api/open/v1/oauth/authorize",
        {
          method: "POST",
          body: {
            client_id: clientId,
            redirect_uri: redirectUri,
            scopes: activeScopes,
            code_challenge: codeChallenge,
            code_challenge_method: codeChallengeMethod,
          },
        },
      );
      setResult(res);
      const target = buildRedirectUrl(redirectUri, {
        code: res.code,
        state,
      });
      if (target && typeof window !== "undefined") {
        window.location.assign(target);
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeny = () => {
    setDenied(true);
    // Do NOT navigate to redirect_uri on deny: the browser cannot check it
    // against the client's registered redirect URIs, so an attacker-crafted
    // consent link could bounce the admin to an arbitrary site after they
    // click 拒绝. The server re-validates redirect_uri when a code is
    // actually issued (approve), so only that path may redirect.
    // (F-ceceaf2257)
  };

  return (
    <div className="mx-auto flex min-h-[70vh] max-w-lg items-center justify-center p-4 console-view-enter">
      <Card className="w-full bg-[var(--console-surface,var(--card))] border-[var(--console-border,var(--border))] shadow-[var(--console-shadow-card,none)] console-modal-in">
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-2 text-lg">
              <Lock className="h-4 w-4 text-[var(--console-ink-secondary,var(--primary))]" />
              {t("oauth.console_title", {
                defaultValue: "管理员 OAuth 应用授权",
              })}
            </CardTitle>
            <Badge
              variant="outline"
              className={
                isVerified
                  ? "border-[var(--console-status-ok-border,var(--border))] bg-[var(--console-status-ok-fill,var(--muted))] text-[var(--console-status-ok-text,var(--foreground))]"
                  : "border-[var(--console-status-warn-border,var(--border))] bg-[var(--console-status-warn-fill,var(--muted))] text-[var(--console-status-warn-text,var(--foreground))]"
              }
            >
              {isVerified ? (
                <span className="inline-flex items-center gap-1">
                  <ShieldCheck className="h-3.5 w-3.5" />
                  {t("oauth.trust_verified", { defaultValue: "已审核" })}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1">
                  <ShieldAlert className="h-3.5 w-3.5" />
                  {t("oauth.trust_unverified", { defaultValue: "未审核" })}
                </span>
              )}
            </Badge>
          </div>
          <CardDescription>
            {t("oauth.console_desc", {
              defaultValue: "第三方应用请求代表当前管理员账号访问控制面 API。",
            })}
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-4">
          <div className="rounded-lg border border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--muted))] p-3.5 text-sm space-y-2">
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs text-[var(--console-ink-secondary,var(--muted-foreground))]">
                {t("oauth.app_name", { defaultValue: "应用名称" })}
              </span>
              <span
                className="font-medium text-foreground text-right truncate"
                data-testid="oauth-app-name"
              >
                {clientName || "-"}
              </span>
            </div>
            {clientId && (
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs text-[var(--console-ink-secondary,var(--muted-foreground))]">
                  Client ID
                </span>
                <span className="font-mono text-xs text-foreground truncate">
                  {clientId}
                </span>
              </div>
            )}
            {user?.email && (
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs text-[var(--console-ink-secondary,var(--muted-foreground))]">
                  {t("oauth.admin_account", { defaultValue: "授权管理员" })}
                </span>
                <span className="text-xs font-medium text-foreground truncate">
                  {user.email}
                </span>
              </div>
            )}
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs text-[var(--console-ink-secondary,var(--muted-foreground))]">
                {t("oauth.domain_scope", { defaultValue: "域名隔离范围" })}
              </span>
              <span
                className="inline-flex items-center gap-1 text-xs font-medium text-foreground tabular-nums"
                data-testid="oauth-domain-scope"
              >
                <Globe className="h-3.5 w-3.5 text-[var(--console-ink-muted,var(--muted-foreground))]" />
                {requestedDomainScope === "selected"
                  ? t("oauth.domain_scope_selected", {
                      count: allowedDomainIds.length,
                      defaultValue: `指定域名 (${allowedDomainIds.length})`,
                    })
                  : t("oauth.domain_scope_all", {
                      defaultValue: "全部域名 (all)",
                    })}
              </span>
            </div>
          </div>

          <div className="space-y-2">
            <div className="text-xs font-medium text-[var(--console-ink-secondary,var(--muted-foreground))]">
              {t("oauth.rbac_scopes", {
                defaultValue: "请求的管理员 RBAC 权限 Scope",
              })}
            </div>
            {requestedScopes.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {t("oauth.no_scopes", { defaultValue: "未请求额外权限" })}
              </p>
            ) : (
              <div className="divide-y divide-[var(--console-border,var(--border))] rounded-lg border border-[var(--console-border,var(--border))] overflow-hidden">
                {requestedScopes.map((scope) => (
                  <label
                    key={scope}
                    className="flex items-center gap-2.5 px-3 py-2 text-sm cursor-pointer bg-[var(--console-surface,var(--card))] hover:bg-[var(--console-surface-hover,var(--accent))] transition-colors"
                  >
                    <Checkbox
                      checked={Boolean(selectedScopes[scope])}
                      onCheckedChange={(checked) =>
                        handleToggleScope(scope, Boolean(checked))
                      }
                    />
                    <span className="font-mono text-xs text-foreground">
                      {scope}
                    </span>
                  </label>
                ))}
              </div>
            )}
          </div>

          {error && (
            <p
              role="alert"
              className="rounded-lg border border-[var(--console-status-danger-border,var(--destructive))] bg-[var(--console-status-danger-fill,hsl(var(--destructive)/0.1))] px-3 py-2 text-sm text-[var(--console-status-danger-text,var(--destructive))]"
            >
              {error}
            </p>
          )}
          {denied && (
            <p className="text-sm text-[var(--console-ink-secondary,var(--muted-foreground))]">
              {t("oauth.denied_notice", { defaultValue: "已拒绝该授权请求。" })}
            </p>
          )}
          {result && (
            <p className="rounded-lg border border-[var(--console-status-ok-border,var(--border))] bg-[var(--console-status-ok-fill,var(--muted))] px-3 py-2 text-sm text-[var(--console-status-ok-text,var(--foreground))]">
              {t("oauth.approved_notice", {
                defaultValue: "已批准授权，正在跳转回应用…",
              })}
            </p>
          )}
        </CardContent>

        <CardFooter className="flex justify-end gap-2 border-t border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--muted))] py-3">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-9 px-4 console-press"
            onClick={handleDeny}
            disabled={submitting || denied}
          >
            {t("oauth.deny", { defaultValue: "拒绝" })}
          </Button>
          <Button
            type="button"
            size="sm"
            className="h-9 px-4 console-press"
            onClick={() => void handleApprove()}
            disabled={submitting || denied || !clientId}
          >
            {submitting
              ? t("oauth.approving", { defaultValue: "授权中..." })
              : t("oauth.approve", { defaultValue: "批准授权" })}
          </Button>
        </CardFooter>
      </Card>
    </div>
  );
}
