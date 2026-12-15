import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ExternalLink, ShieldCheck } from "lucide-react";
import { request } from "@/lib/api/client";
import { useApiErrorMessage } from "@/lib/api/use-api-error-message";
import { InlineAlert } from "@/components/console";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";

interface PrivacyPolicyResponse {
  contact_email: string;
  custom_markdown: string;
  effective_contact_email: string;
  effective_site_name: string;
  public_url: string;
  updated_at?: string;
}

const CONSOLE_CARD_CLASS =
  "border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--card))] shadow-[var(--console-shadow-card,none)]";

const TEXTAREA_CLASS =
  "min-h-40 w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function PrivacyPolicyPanel({
  canManage,
}: {
  canManage: boolean;
}) {
  const { t } = useTranslation();
  const errorMessage = useApiErrorMessage();

  const [contactEmail, setContactEmail] = useState("");
  const [customMarkdown, setCustomMarkdown] = useState("");
  const [effectiveContact, setEffectiveContact] = useState("");
  const [updatedAt, setUpdatedAt] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<unknown>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await request<PrivacyPolicyResponse>(
        "/api/v1/system/privacy-policy",
      );
      setContactEmail(res.contact_email ?? "");
      setCustomMarkdown(res.custom_markdown ?? "");
      setEffectiveContact(res.effective_contact_email ?? "");
      setUpdatedAt(res.updated_at ?? "");
    } catch (err: unknown) {
      setLoadError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManage || saving) return;
    setSaving(true);
    try {
      const res = await request<PrivacyPolicyResponse>(
        "/api/v1/system/privacy-policy",
        {
          method: "PUT",
          body: {
            contact_email: contactEmail.trim(),
            custom_markdown: customMarkdown,
          },
        },
      );
      setContactEmail(res.contact_email ?? "");
      setCustomMarkdown(res.custom_markdown ?? "");
      setEffectiveContact(res.effective_contact_email ?? "");
      setUpdatedAt(res.updated_at ?? "");
      toast.success(
        t("system.privacy.saved", { defaultValue: "隐私政策配置已保存" }),
      );
    } catch (err: unknown) {
      toast.error(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card className={CONSOLE_CARD_CLASS}>
      <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
        <div className="space-y-1">
          <CardTitle className="flex items-center gap-2 text-[15px] font-semibold">
            <ShieldCheck className="h-4 w-4 text-primary shrink-0" />
            <span>
              {t("system.privacy.title", { defaultValue: "隐私政策页面" })}
            </span>
          </CardTitle>
          <CardDescription>
            {t("system.privacy.desc", {
              defaultValue:
                "公开免登录访问地址 /privacy，默认提供符合自托管与 Google OAuth 合规要求的中英双语标准模板，可按需覆写联系邮箱或正文。",
            })}
          </CardDescription>
        </div>
        <Button
          asChild
          type="button"
          size="sm"
          variant="outline"
          className="h-8 shrink-0 console-press"
        >
          <a href="/privacy" target="_blank" rel="noopener noreferrer">
            {t("system.privacy.preview", { defaultValue: "查看 /privacy" })}
            <ExternalLink className="h-3.5 w-3.5 ml-1.5" />
          </a>
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        {loadError !== null && (
          <InlineAlert
            variant="destructive"
            message={errorMessage(loadError)}
            action={
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void load()}
              >
                {t("action.retry", { defaultValue: "重试" })}
              </Button>
            }
          />
        )}

        <form onSubmit={(e) => void handleSave(e)} className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="privacy-contact-email"
              className="text-sm font-medium leading-none"
            >
              {t("system.privacy.contact_email_label", {
                defaultValue: "隐私联系邮箱",
              })}
            </label>
            <Input
              id="privacy-contact-email"
              type="email"
              value={contactEmail}
              disabled={!canManage || loading || saving}
              placeholder={effectiveContact || "postmaster@example.com"}
              onChange={(e) => setContactEmail(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              {t("system.privacy.contact_email_hint", {
                defaultValue:
                  "留空时默认使用 postmaster@主域名（当前生效：{{email}}）。",
                email: effectiveContact || "postmaster@example.com",
              })}
            </p>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="privacy-custom-markdown"
              className="text-sm font-medium leading-none"
            >
              {t("system.privacy.custom_markdown_label", {
                defaultValue: "自定义隐私政策正文（Markdown，可选）",
              })}
            </label>
            <textarea
              id="privacy-custom-markdown"
              className={TEXTAREA_CLASS}
              value={customMarkdown}
              disabled={!canManage || loading || saving}
              placeholder={t("system.privacy.custom_markdown_placeholder", {
                defaultValue:
                  "留空则自动渲染内置中英双语标准隐私政策（含自托管声明与 Google API Limited Use 条款）。支持标题（# / ##）、列表、粗体、行内代码与 https/mailto 链接。",
              })}
              onChange={(e) => setCustomMarkdown(e.target.value)}
            />
          </div>

          <div className="flex items-center justify-between gap-3 flex-wrap">
            <span className="text-xs text-muted-foreground">
              {updatedAt
                ? t("system.privacy.last_updated", {
                    defaultValue: "上次更新：{{date}}",
                    date: updatedAt,
                  })
                : t("system.privacy.using_default", {
                    defaultValue: "当前使用内置标准隐私政策模板",
                  })}
            </span>
            {canManage && (
              <Button
                type="submit"
                size="sm"
                disabled={loading || saving}
                className="console-press"
              >
                {saving
                  ? t("action.saving", { defaultValue: "保存中..." })
                  : t("action.save", { defaultValue: "保存" })}
              </Button>
            )}
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
