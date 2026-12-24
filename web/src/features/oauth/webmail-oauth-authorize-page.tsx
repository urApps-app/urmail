import { useMemo, useState } from "react";
import { Navigate, useLocation, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { AlertTriangle, Mail, ShieldAlert, ShieldCheck } from "lucide-react";
import {
  getMailboxAddress,
  hasMailboxSession,
  mailboxRequest,
} from "@/features/mailbox/mailbox-api";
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

/** Scopes that are never pre-selected on the consent screen. */
const HIGH_RISK_MAIL_SCOPES = new Set([
  "mail:send",
  "mail:delete",
  "calendar:delete",
  "contacts:delete",
  "tasks:delete",
  "notes:delete",
  "apps:destructive",
]);

/**
 * Scopes that additionally need an explicit acknowledgement before the grant
 * can be approved. `apps:destructive` lets an MCP client ask third-party app
 * tools to delete or irreversibly change data (every single call still needs
 * an in-app approval, but the member must understand what they are enabling).
 */
const ACK_REQUIRED_SCOPES = new Set(["apps:destructive"]);

const SCOPE_DESCRIPTIONS: Record<
  string,
  { key: string; defaultValue: string }
> = {
  "mail:read": {
    key: "oauth.scope_mail_read",
    defaultValue: "读取邮件、文件夹、会话与标签",
  },
  "mail:write": {
    key: "oauth.scope_mail_write",
    defaultValue: "管理邮件（移动邮件、修改标签与状态标记）",
  },
  "mail:draft": {
    key: "oauth.scope_mail_draft",
    defaultValue: "创建并保存邮件草稿",
  },
  "mail:send": {
    key: "oauth.scope_mail_send",
    defaultValue: "代表你发送邮件",
  },
  "mail:delete": {
    key: "oauth.scope_mail_delete",
    defaultValue: "将邮件移至回收站或永久删除邮件",
  },
  "calendar:read": {
    key: "oauth.scope_calendar_read",
    defaultValue: "读取你的日历与日程事件",
  },
  "calendar:write": {
    key: "oauth.scope_calendar_write",
    defaultValue: "创建并修改日程事件",
  },
  "calendar:delete": {
    key: "oauth.scope_calendar_delete",
    defaultValue: "删除日程事件",
  },
  "contacts:read": {
    key: "oauth.scope_contacts_read",
    defaultValue: "读取你的个人联系人",
  },
  "contacts:write": {
    key: "oauth.scope_contacts_write",
    defaultValue: "创建并修改个人联系人",
  },
  "contacts:delete": {
    key: "oauth.scope_contacts_delete",
    defaultValue: "删除个人联系人",
  },
  "directory:read": {
    key: "oauth.scope_directory_read",
    defaultValue: "搜索并查看组织通讯录成员",
  },
  "tasks:read": {
    key: "oauth.scope_tasks_read",
    defaultValue: "读取你的任务项目与待办事项",
  },
  "tasks:write": {
    key: "oauth.scope_tasks_write",
    defaultValue: "创建并修改待办任务",
  },
  "tasks:delete": {
    key: "oauth.scope_tasks_delete",
    defaultValue: "删除待办任务",
  },
  "notes:read": {
    key: "oauth.scope_notes_read",
    defaultValue: "读取你的笔记",
  },
  "notes:write": {
    key: "oauth.scope_notes_write",
    defaultValue: "创建并修改笔记",
  },
  "notes:delete": {
    key: "oauth.scope_notes_delete",
    defaultValue: "删除笔记",
  },
  "apps:read": {
    key: "oauth.scope_apps_read",
    defaultValue: "调用你已启用应用的只读工具",
  },
  "apps:write": {
    key: "oauth.scope_apps_write",
    defaultValue: "调用你已启用应用中会创建或修改数据的工具",
  },
  "apps:destructive": {
    key: "oauth.scope_apps_destructive",
    defaultValue: "可请求应用执行破坏性工具调用（删除或不可逆修改数据）",
  },
  "ai:run": {
    key: "oauth.scope_ai_run",
    defaultValue: "对你的工作台内容调用已启用的 AI 助手任务",
  },
  "workspace:read": {
    key: "oauth.scope_workspace_read",
    defaultValue: "读取工作台通知、统一搜索、回收站、小组件与偏好设置",
  },
  "workspace:write": {
    key: "oauth.scope_workspace_write",
    defaultValue: "管理工作台通知、回收站与偏好设置",
  },
  offline_access: {
    key: "oauth.scope_offline_access",
    defaultValue: "离线保持访问权限（签发刷新令牌）",
  },
};

export interface WebmailOAuthAuthorizeResult {
  code: string;
  expires_at: string;
}

const ALLOWED_OAUTH_REDIRECT_PROTOCOLS = new Set([
  "https:",
  "http:",
  "cn.urmail.client:",
  "urmail:",
]);

function buildRedirectUrl(
  redirectUri: string,
  params: Record<string, string>,
): string | null {
  if (!redirectUri) return null;
  try {
    const url = new URL(redirectUri);
    if (!ALLOWED_OAUTH_REDIRECT_PROTOCOLS.has(url.protocol)) return null;
    for (const [k, v] of Object.entries(params)) {
      if (v) url.searchParams.set(k, v);
    }
    return url.toString();
  } catch {
    return null;
  }
}

export function WebmailOAuthAuthorizePage() {
  const { t } = useTranslation();
  const location = useLocation();
  const errorMessage = useApiErrorMessage();
  const [searchParams] = useSearchParams();

  const hasSession = hasMailboxSession();
  const mailboxAddress = getMailboxAddress();

  const clientId = searchParams.get("client_id")?.trim() ?? "";
  // The app name and trust tier are security-relevant display values and
  // must not come from the query string: an attacker-crafted authorize link
  // could otherwise present an unverified client as a verified, arbitrarily
  // named application. Identify the client by client_id and always render
  // the unverified badge (fail-closed until the server supplies client
  // metadata). (F-c06ecbe6bc)
  const clientName = clientId;
  const redirectUri = searchParams.get("redirect_uri")?.trim() ?? "";
  const state = searchParams.get("state")?.trim() ?? "";
  const codeChallenge = searchParams.get("code_challenge")?.trim() ?? "";
  const codeChallengeMethod =
    searchParams.get("code_challenge_method")?.trim() || "S256";
  const deviceId = searchParams.get("device_id")?.trim() ?? "";
  const isVerified = false;

  const requestedScopes = useMemo(() => {
    const raw = searchParams.get("scope") ?? "";
    const parts = raw
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    return Array.from(new Set(parts));
  }, [searchParams]);

  // High-risk scopes (mail:send, *:delete, apps:destructive) MUST be
  // unchecked by default.
  const [selectedScopes, setSelectedScopes] = useState<Record<string, boolean>>(
    () =>
      Object.fromEntries(
        requestedScopes.map((s) => [s, !HIGH_RISK_MAIL_SCOPES.has(s)]),
      ),
  );
  const [destructiveAck, setDestructiveAck] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<WebmailOAuthAuthorizeResult | null>(
    null,
  );
  const [denied, setDenied] = useState(false);

  if (!hasSession) {
    const next = encodeURIComponent(`${location.pathname}${location.search}`);
    return <Navigate to={`/login?next=${next}`} replace />;
  }

  const activeScopes = requestedScopes.filter((s) => selectedScopes[s]);
  const needsAck = activeScopes.some((s) => ACK_REQUIRED_SCOPES.has(s));
  // Un-ticking the scope also withdraws the acknowledgement (checked below on
  // approve, so a stale ack can never carry over to a re-selected scope).
  const ackSatisfied = !needsAck || destructiveAck;

  const handleToggleScope = (scope: string, checked: boolean) => {
    setSelectedScopes((prev) => ({ ...prev, [scope]: checked }));
    if (ACK_REQUIRED_SCOPES.has(scope)) setDestructiveAck(false);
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
    if (!ackSatisfied) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await mailboxRequest<WebmailOAuthAuthorizeResult>(
        "/api/open/v1/oauth/authorize",
        {
          method: "POST",
          body: {
            client_id: clientId,
            subject_type: "mailbox",
            redirect_uri: redirectUri,
            scopes: activeScopes,
            code_challenge: codeChallenge,
            code_challenge_method: codeChallengeMethod,
            ...(deviceId ? { device_id: deviceId } : {}),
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
    // consent link could bounce the member to an arbitrary site after they
    // click 拒绝. The server re-validates redirect_uri when a code is
    // actually issued (approve), so only that path may redirect.
    // (F-12adeff4e6)
  };

  return (
    <div className="mx-auto flex min-h-screen max-w-lg items-center justify-center p-4">
      <Card className="w-full">
        <CardHeader>
          <div className="flex items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-2 text-lg">
              <Mail className="h-5 w-5 text-primary" />
              {t("oauth.webmail_title", {
                defaultValue: "个人邮箱 OAuth 授权",
              })}
            </CardTitle>
            <Badge variant={isVerified ? "default" : "secondary"}>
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
            {t("oauth.webmail_desc", {
              defaultValue: "第三方应用请求访问您的个人邮箱数据。",
            })}
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-4">
          <div className="rounded-md border border-border bg-muted/40 p-3 text-sm space-y-1">
            <div className="flex items-center justify-between">
              <span className="text-muted-foreground">
                {t("oauth.app_name", { defaultValue: "应用名称" })}
              </span>
              <span className="font-medium" data-testid="oauth-app-name">
                {clientName || "-"}
              </span>
            </div>
            {mailboxAddress && (
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">
                  {t("oauth.mailbox_account", { defaultValue: "当前邮箱" })}
                </span>
                <span className="text-xs font-medium">{mailboxAddress}</span>
              </div>
            )}
          </div>

          <div className="space-y-2">
            <div className="text-sm font-medium">
              {t("oauth.mailbox_scopes", {
                defaultValue: "请求的邮箱权限 Scope",
              })}
            </div>
            {requestedScopes.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                {t("oauth.no_scopes", { defaultValue: "未请求额外权限" })}
              </p>
            ) : (
              <div className="space-y-2 rounded-md border border-border p-3">
                {requestedScopes.map((scope) => {
                  const highRisk = HIGH_RISK_MAIL_SCOPES.has(scope);
                  const desc = SCOPE_DESCRIPTIONS[scope];
                  return (
                    <label
                      key={scope}
                      className="flex items-center justify-between gap-2.5 text-sm cursor-pointer"
                    >
                      <span className="flex items-center gap-2.5">
                        <Checkbox
                          checked={Boolean(selectedScopes[scope])}
                          aria-label={scope}
                          onCheckedChange={(checked) =>
                            handleToggleScope(scope, Boolean(checked))
                          }
                        />
                        <span className="flex flex-col">
                          <span className="font-mono text-xs">{scope}</span>
                          {desc && (
                            <span className="text-xs text-muted-foreground">
                              {t(desc.key, { defaultValue: desc.defaultValue })}
                            </span>
                          )}
                        </span>
                      </span>
                      {highRisk && (
                        <Badge
                          variant="destructive"
                          className="inline-flex items-center gap-1 text-[10px]"
                        >
                          <AlertTriangle className="h-3 w-3" />
                          {t("oauth.high_risk_scope", {
                            defaultValue: "高危权限",
                          })}
                        </Badge>
                      )}
                    </label>
                  );
                })}
              </div>
            )}
          </div>

          {needsAck && (
            <div
              role="alert"
              data-testid="oauth-destructive-warning"
              className="space-y-2 rounded-md border border-destructive bg-destructive/10 p-3 text-sm"
            >
              <div className="flex items-center gap-2 font-medium text-destructive">
                <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                {t("oauth.destructive_warning_title", {
                  defaultValue: "高风险权限：应用的破坏性操作",
                })}
              </div>
              <p className="text-xs text-foreground">
                {t("oauth.destructive_warning_body", {
                  defaultValue:
                    "授予后，该应用可以请求你已启用的应用执行删除或不可逆修改数据的操作。每一次破坏性调用仍会先被拦下，等你在 urMail 中逐条批准才会执行，但误批准无法撤销。请仅在信任该应用时继续。",
                })}
              </p>
              <label className="flex items-start gap-2 text-xs cursor-pointer">
                <Checkbox
                  checked={destructiveAck}
                  aria-label={t("oauth.destructive_ack", {
                    defaultValue: "我已了解风险，确认授予该权限",
                  })}
                  onCheckedChange={(checked) =>
                    setDestructiveAck(Boolean(checked))
                  }
                  data-testid="oauth-destructive-ack"
                />
                <span>
                  {t("oauth.destructive_ack", {
                    defaultValue: "我已了解风险，确认授予该权限",
                  })}
                </span>
              </label>
            </div>
          )}

          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          {denied && (
            <p className="text-sm text-muted-foreground">
              {t("oauth.denied_notice", { defaultValue: "已拒绝该授权请求。" })}
            </p>
          )}
          {result && (
            <p className="text-sm text-primary">
              {t("oauth.approved_notice", {
                defaultValue: "已批准授权，正在跳转回应用…",
              })}
            </p>
          )}
        </CardContent>

        <CardFooter className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={handleDeny}
            disabled={submitting || denied}
          >
            {t("oauth.deny", { defaultValue: "拒绝" })}
          </Button>
          <Button
            type="button"
            onClick={() => void handleApprove()}
            disabled={submitting || denied || !clientId || !ackSatisfied}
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
