import { useCallback, useEffect, useState } from "react";
import { Navigate, useLocation, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  CheckCircle2,
  MonitorSmartphone,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import { useAuth } from "@/app/auth-context";
import {
  getMailboxAddress,
  hasMailboxSession,
  mailboxRequest,
} from "@/features/mailbox/mailbox-api";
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
} from "@urmail/ui";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface DeviceCodeLookupResponse {
  user_code: string;
  client_id: string;
  client_name: string;
  sub_type: string;
  scopes: string[];
  status: string;
  expires_at: string;
}

interface DeviceCodeApproveResponse {
  status: string;
  user_code: string;
}

function normalizeUserCode(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9-]/g, "")
    .slice(0, 16);
}

/**
 * RFC 8628 Device Authorization approval page (/oauth/device).
 * Used by headless / CLI / device-code OAuth clients to confirm user_code.
 */
export function OAuthDevicePage() {
  const { t } = useTranslation();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const auth = useAuth();
  const errorMessage = useApiErrorMessage();

  const hasMailSess = hasMailboxSession();
  const mailboxAddress =
    getMailboxAddress() || auth.mailbox?.address || auth.user?.email || "";
  const isSignedIn = hasMailSess || auth.isAuthenticated;

  const initialCode = normalizeUserCode(searchParams.get("user_code") ?? "");
  const [userCode, setUserCode] = useState(initialCode);
  const [lookup, setLookup] = useState<DeviceCodeLookupResponse | null>(null);
  const [lookingUp, setLookingUp] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [decision, setDecision] = useState<"approved" | "denied" | null>(null);

  const callDeviceApi = useCallback(
    async <T,>(
      path: string,
      init?: {
        method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
        body?: unknown;
      },
    ): Promise<T> => {
      if (hasMailSess) {
        return mailboxRequest<T>(path, init);
      }
      return request<T>(path, {
        method: init?.method ?? "GET",
        body: init?.body,
      });
    },
    [hasMailSess],
  );

  const performLookup = useCallback(
    async (codeToCheck: string) => {
      const cleaned = normalizeUserCode(codeToCheck);
      if (!cleaned) {
        setLookup(null);
        return;
      }
      setLookingUp(true);
      setError(null);
      try {
        const res = await callDeviceApi<DeviceCodeLookupResponse>(
          `/api/open/v1/oauth/device/lookup?user_code=${encodeURIComponent(cleaned)}`,
        );
        setLookup(res);
      } catch (err) {
        setLookup(null);
        setError(errorMessage(err));
      } finally {
        setLookingUp(false);
      }
    },
    [callDeviceApi, errorMessage],
  );

  useEffect(() => {
    if (!isSignedIn || !initialCode) return;
    void performLookup(initialCode);
  }, [isSignedIn, initialCode, performLookup]);

  if (!isSignedIn && auth.isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center p-4 text-sm text-muted-foreground">
        {t("state.loading")}
      </div>
    );
  }

  if (!isSignedIn) {
    const next = encodeURIComponent(`${location.pathname}${location.search}`);
    return <Navigate to={`/login?next=${next}`} replace />;
  }

  const handleDecision = async (approved: boolean) => {
    const cleaned = normalizeUserCode(userCode);
    if (!cleaned) {
      setError(
        t("oauth.device_code_required", {
          defaultValue: "请输入设备显示的验证码",
        }),
      );
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await callDeviceApi<DeviceCodeApproveResponse>(
        "/api/open/v1/oauth/device/approve",
        {
          method: "POST",
          body: {
            user_code: cleaned,
            approved,
            deny: !approved,
          },
        },
      );
      setDecision(res.status === "denied" || !approved ? "denied" : "approved");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto flex min-h-screen max-w-md items-center justify-center p-4">
      <Card className="w-full">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-lg">
            <MonitorSmartphone className="h-5 w-5 text-primary" />
            {t("oauth.device_title", { defaultValue: "设备登录授权" })}
          </CardTitle>
          <CardDescription>
            {t("oauth.device_desc", {
              defaultValue: "输入另一台设备或命令行显示的验证码以确认授权。",
            })}
          </CardDescription>
        </CardHeader>

        <CardContent className="space-y-4">
          {mailboxAddress && (
            <div className="flex items-center justify-between rounded-md border border-border bg-muted/40 px-3 py-2 text-sm">
              <span className="text-muted-foreground">
                {t("oauth.mailbox_account", { defaultValue: "当前账号" })}
              </span>
              <span className="font-medium">{mailboxAddress}</span>
            </div>
          )}

          {decision === "approved" ? (
            <div
              className="flex flex-col items-center gap-2 rounded-md border border-emerald-500/30 bg-emerald-500/10 p-4 text-center"
              data-testid="device-approved-banner"
            >
              <CheckCircle2 className="h-8 w-8 text-emerald-600" />
              <p className="font-medium">
                {t("oauth.device_approved_title", {
                  defaultValue: "设备已获授权",
                })}
              </p>
              <p className="text-xs text-muted-foreground">
                {t("oauth.device_approved_desc", {
                  defaultValue: "您可以关闭此页面，返回原设备继续使用。",
                })}
              </p>
            </div>
          ) : decision === "denied" ? (
            <div
              className="flex flex-col items-center gap-2 rounded-md border border-destructive/30 bg-destructive/10 p-4 text-center"
              data-testid="device-denied-banner"
            >
              <XCircle className="h-8 w-8 text-destructive" />
              <p className="font-medium">
                {t("oauth.device_denied_title", {
                  defaultValue: "已拒绝该设备请求",
                })}
              </p>
            </div>
          ) : (
            <>
              <div className="space-y-2">
                <Label htmlFor="oauth-device-user-code">
                  {t("oauth.device_code_label", { defaultValue: "设备验证码" })}
                </Label>
                <div className="flex gap-2">
                  <Input
                    id="oauth-device-user-code"
                    value={userCode}
                    onChange={(e) => {
                      setUserCode(normalizeUserCode(e.target.value));
                      setLookup(null);
                      setError(null);
                    }}
                    placeholder="ABCD-EFGH"
                    autoComplete="off"
                    spellCheck={false}
                    className="font-mono tracking-widest uppercase"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    disabled={lookingUp || !userCode}
                    onClick={() => void performLookup(userCode)}
                  >
                    {t("oauth.device_verify_code", { defaultValue: "核验" })}
                  </Button>
                </div>
              </div>

              {lookup && (
                <div
                  className="space-y-2 rounded-md border border-border bg-muted/30 p-3 text-sm"
                  data-testid="device-lookup-summary"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">
                      {t("oauth.app_name", { defaultValue: "应用名称" })}
                    </span>
                    <span className="inline-flex items-center gap-1 font-medium">
                      <ShieldCheck className="h-3.5 w-3.5 text-primary" />
                      {lookup.client_name || lookup.client_id}
                    </span>
                  </div>
                  {lookup.scopes?.length > 0 && (
                    <div className="space-y-1">
                      <span className="text-xs text-muted-foreground">
                        {t("oauth.mailbox_scopes", {
                          defaultValue: "请求的权限",
                        })}
                      </span>
                      <div className="flex flex-wrap gap-1">
                        {lookup.scopes.map((sc) => (
                          <Badge
                            key={sc}
                            variant="secondary"
                            className="font-mono text-xs"
                          >
                            {sc}
                          </Badge>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {error && (
                <div
                  role="alert"
                  className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
                >
                  {error}
                </div>
              )}
            </>
          )}
        </CardContent>

        {!decision && (
          <CardFooter className="flex justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={submitting || !userCode}
              onClick={() => void handleDecision(false)}
            >
              {t("oauth.deny", { defaultValue: "拒绝" })}
            </Button>
            <Button
              type="button"
              disabled={submitting || !userCode}
              onClick={() => void handleDecision(true)}
            >
              {t("oauth.approve", { defaultValue: "批准授权" })}
            </Button>
          </CardFooter>
        )}
      </Card>
    </div>
  );
}
