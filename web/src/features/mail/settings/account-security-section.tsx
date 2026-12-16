import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link, useInRouterContext } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  changeMailboxPassword,
  clearMailboxSession,
  getMailboxMFAStatus,
  enrollMailboxMFA,
  verifyEnrollMailboxMFA,
  disableMailboxMFA,
  listMailboxAppPasswords,
  createMailboxAppPassword,
  revokeMailboxAppPassword,
  type MailboxAppPasswordView,
} from "@/features/mailbox/mailbox-api";
import { formatFullDate } from "../lib/format-list-date";
import { cn } from "@/lib/utils";
import {
  vellumCard,
  wsBadgeDanger,
  wsBadgeNeutral,
  wsBadgeSuccess,
  wsBtnDangerOutline,
  wsBtnPrimary,
  wsBtnPrimarySm,
  wsBtnSecondarySm,
  wsIconBtn,
  wsInput,
  wsInputSm,
} from "@/features/workspace/components/vellum";
import {
  Shield,
  KeyRound,
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  ExternalLink,
  Smartphone,
  Copy,
  Trash2,
  Plus,
} from "lucide-react";

export interface AccountSecuritySectionProps {
  hideHeader?: boolean;
}

export function AccountSecuritySection({
  hideHeader = false,
}: AccountSecuritySectionProps = {}) {
  const { t, i18n } = useTranslation();
  const inRouter = useInRouterContext();
  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showOldPassword, setShowOldPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [countdown, setCountdown] = useState(3);

  // TOTP 2FA state
  const [mfaEnabled, setMfaEnabled] = useState(false);
  const [recoveryRemaining, setRecoveryRemaining] = useState(0);
  const [mfaEnrollSecret, setMfaEnrollSecret] = useState<string | null>(null);
  const [mfaEnrollUri, setMfaEnrollUri] = useState<string | null>(null);
  const [mfaVerifyCode, setMfaVerifyCode] = useState("");
  const [mfaRecoveryCodes, setMfaRecoveryCodes] = useState<string[]>([]);
  const [mfaDisableCode, setMfaDisableCode] = useState("");
  const [mfaBusy, setMfaBusy] = useState(false);
  const [mfaError, setMfaError] = useState<string | null>(null);

  // Client App Passwords state
  const [appPasswords, setAppPasswords] = useState<MailboxAppPasswordView[]>(
    [],
  );
  const [appName, setAppName] = useState("");
  const [appCurrentPassword, setAppCurrentPassword] = useState("");
  const [newAppSecret, setNewAppSecret] = useState<string | null>(null);
  const [appBusy, setAppBusy] = useState(false);
  const [appError, setAppError] = useState<string | null>(null);

  const loadSecurityExtras = async () => {
    const [mfaRes, appRes] = await Promise.all([
      Promise.resolve(getMailboxMFAStatus?.()).then(
        (r) => r ?? { mfa_enabled: false, recovery_codes_remaining: 0 },
        () => ({ mfa_enabled: false, recovery_codes_remaining: 0 }),
      ),
      Promise.resolve(listMailboxAppPasswords?.()).then(
        (r) => r ?? { app_passwords: [] },
        () => ({ app_passwords: [] }),
      ),
    ]);
    setMfaEnabled(Boolean(mfaRes.mfa_enabled));
    setRecoveryRemaining(mfaRes.recovery_codes_remaining || 0);
    setAppPasswords(appRes.app_passwords || []);
  };

  useEffect(() => {
    void loadSecurityExtras();
  }, []);

  // Password strength calculation
  const getPasswordStrength = (
    pwd: string,
  ): { score: number; label: string; color: string } => {
    if (!pwd) return { score: 0, label: "", color: "bg-transparent" };
    let score = 0;
    if (pwd.length >= 8) score += 1;
    if (/[A-Z]/.test(pwd)) score += 1;
    if (/[a-z]/.test(pwd)) score += 1;
    if (/[0-9]/.test(pwd)) score += 1;
    if (/[^A-Za-z0-9]/.test(pwd)) score += 1;

    if (score < 3)
      return {
        score: 1,
        label: t("settings.security.strength_weak", "Weak"),
        color: "bg-[var(--um-color-danger)]",
      };
    if (score < 5)
      return {
        score: 2,
        label: t("settings.security.strength_medium", "Medium"),
        color: "bg-[var(--um-color-warning)]",
      };
    return {
      score: 3,
      label: t("settings.security.strength_strong", "Strong"),
      color: "bg-[var(--um-success-text)]",
    };
  };

  const strength = getPasswordStrength(newPassword);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!oldPassword) {
      setError(
        t(
          "settings.security.err_old_pwd_required",
          "Current password is required.",
        ),
      );
      return;
    }
    if (newPassword.length < 8) {
      setError(
        t(
          "settings.security.err_pwd_length",
          "New password must be at least 8 characters long.",
        ),
      );
      return;
    }
    if (
      !/[A-Z]/.test(newPassword) ||
      !/[a-z]/.test(newPassword) ||
      !/[0-9]/.test(newPassword)
    ) {
      setError(
        t(
          "settings.security.err_pwd_composition",
          "New password must contain uppercase, lowercase letters, and digits.",
        ),
      );
      return;
    }
    if (newPassword !== confirmPassword) {
      setError(
        t("settings.security.err_pwd_mismatch", "Passwords do not match."),
      );
      return;
    }

    try {
      setSubmitting(true);
      await changeMailboxPassword(oldPassword, newPassword);
      setSuccess(true);

      let remain = 3;
      const interval = setInterval(() => {
        remain -= 1;
        setCountdown(remain);
        if (remain <= 0) {
          clearInterval(interval);
          clearMailboxSession();
          window.location.href = "/login";
        }
      }, 1000);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(
        msg || t("settings.security.err_generic", "Failed to change password."),
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6" data-testid="account-security-section">
      {!hideHeader && (
        <div className="border-b border-[var(--um-border)] pb-4">
          <h3 className="text-base font-semibold text-[var(--um-ink)] flex items-center gap-2">
            <KeyRound className="w-5 h-5 text-[var(--um-ink-secondary)]" />
            <span>{t("settings.security.title", "Account & Security")}</span>
          </h3>
          <p className="text-xs text-[var(--um-ink-secondary)] mt-1">
            {t(
              "settings.security.subtitle",
              "Manage your account authentication credentials and login security.",
            )}
          </p>
        </div>
      )}

      {/* Change Password */}
      <div
        data-testid="mailbox-password-card"
        className={cn(vellumCard, "space-y-4 p-5")}
      >
        <div className="flex items-center gap-2">
          <KeyRound className="w-4 h-4 text-[var(--um-ink-secondary)]" />
          <h4 className="text-sm font-semibold tracking-[-0.01em] text-[var(--um-ink)]">
            {t("page.mailboxes.change_password", "Change password")}
          </h4>
        </div>

        {success ? (
          <div className="p-4 bg-[var(--um-success-fill)] border border-[var(--um-success-border)] rounded-lg text-[var(--um-color-success)] text-sm flex items-start gap-3">
            <CheckCircle2 className="w-5 h-5 text-[var(--um-success-text)] shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">
                {t(
                  "settings.security.success_title",
                  "Password changed successfully!",
                )}
              </p>
              <p className="text-xs text-[var(--um-success-text-strong)] mt-1">
                {t(
                  "settings.security.redirecting",
                  "Please sign in again. Redirecting to login page in {{count}}s...",
                  { count: countdown },
                )}
              </p>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="space-y-4 max-w-md">
            {error && (
              <div className="p-3 bg-[var(--um-danger-fill-soft)] border border-[var(--um-danger-border)] rounded-lg text-[var(--um-danger-text)] text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            {/* Current Password */}
            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--um-ink-emphasis)]">
                {t("settings.security.current_password", "Current Password")}
              </label>
              <div className="relative">
                <Input
                  data-testid="input-old-password"
                  type={showOldPassword ? "text" : "password"}
                  value={oldPassword}
                  onChange={(e) => setOldPassword(e.target.value)}
                  required
                  className={cn(wsInput, "pr-10")}
                />
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  onClick={() => setShowOldPassword((prev) => !prev)}
                  className="absolute right-1 top-1 h-7 w-7 text-[var(--um-ink-secondary)] hover:text-[var(--um-ink)]"
                  title={t(
                    "settings.security.toggle_visibility",
                    "Toggle visibility",
                  )}
                  aria-label={t(
                    "settings.security.toggle_visibility",
                    "Toggle visibility",
                  )}
                >
                  {showOldPassword ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </Button>
              </div>
            </div>

            {/* New Password */}
            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--um-ink-emphasis)]">
                {t("settings.security.new_password", "New Password")}
              </label>
              <div className="relative">
                <Input
                  data-testid="input-new-password"
                  type={showNewPassword ? "text" : "password"}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  required
                  className={cn(wsInput, "pr-10")}
                />
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  onClick={() => setShowNewPassword((prev) => !prev)}
                  className="absolute right-1 top-1 h-7 w-7 text-[var(--um-ink-secondary)] hover:text-[var(--um-ink)]"
                  title={t(
                    "settings.security.toggle_visibility",
                    "Toggle visibility",
                  )}
                  aria-label={t(
                    "settings.security.toggle_visibility",
                    "Toggle visibility",
                  )}
                >
                  {showNewPassword ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </Button>
              </div>

              {/* Password strength bar */}
              {newPassword && (
                <div className="mt-2 space-y-1">
                  <div className="flex justify-between items-center text-xs text-[var(--um-ink-secondary)]">
                    <span>
                      {t("settings.security.strength", "Password strength")}:
                    </span>
                    <span className="font-semibold">{strength.label}</span>
                  </div>
                  <div className="h-1.5 w-full bg-[var(--um-border)] rounded-full overflow-hidden flex gap-1">
                    <div
                      className={`h-full flex-1 transition-colors ${
                        strength.score >= 1 ? strength.color : "bg-transparent"
                      }`}
                    />
                    <div
                      className={`h-full flex-1 transition-colors ${
                        strength.score >= 2 ? strength.color : "bg-transparent"
                      }`}
                    />
                    <div
                      className={`h-full flex-1 transition-colors ${
                        strength.score >= 3 ? strength.color : "bg-transparent"
                      }`}
                    />
                  </div>
                  <p className="text-xs text-[var(--um-ink-secondary)]">
                    {t(
                      "settings.security.requirements_hint",
                      "Requires at least 8 characters with uppercase, lowercase, and numbers.",
                    )}
                  </p>
                </div>
              )}
            </div>

            {/* Confirm Password */}
            <div>
              <label className="mb-1 block text-xs font-semibold text-[var(--um-ink-emphasis)]">
                {t(
                  "settings.security.confirm_password",
                  "Confirm New Password",
                )}
              </label>
              <div className="relative">
                <Input
                  data-testid="input-confirm-password"
                  type={showConfirmPassword ? "text" : "password"}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  required
                  className={cn(wsInput, "pr-10")}
                />
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  onClick={() => setShowConfirmPassword((prev) => !prev)}
                  className="absolute right-1 top-1 h-7 w-7 text-[var(--um-ink-secondary)] hover:text-[var(--um-ink)]"
                  title={t(
                    "settings.security.toggle_visibility",
                    "Toggle visibility",
                  )}
                  aria-label={t(
                    "settings.security.toggle_visibility",
                    "Toggle visibility",
                  )}
                >
                  {showConfirmPassword ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </Button>
              </div>
            </div>

            <Button
              data-testid="btn-change-password"
              type="submit"
              size="sm"
              disabled={submitting}
              className={wsBtnPrimary}
            >
              <Shield className="w-3.5 h-3.5" />
              <span>
                {submitting
                  ? t("common.saving", "Saving...")
                  : t("settings.security.update_btn", "Update Password")}
              </span>
            </Button>
          </form>
        )}
      </div>

      {/* Two-Factor Authentication (TOTP) */}
      <div
        data-testid="mailbox-mfa-card"
        className={cn(vellumCard, "space-y-3 p-5")}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Smartphone className="h-4 w-4 text-[var(--um-ink-secondary)]" />
            <h4 className="text-sm font-semibold tracking-[-0.01em] text-[var(--um-ink)]">
              {t(
                "settings.security.mfa_title",
                "Two-Factor Authentication (TOTP)",
              )}
            </h4>
          </div>
          <span className={mfaEnabled ? wsBadgeSuccess : wsBadgeNeutral}>
            {mfaEnabled
              ? t("settings.security.mfa_enabled", "Enabled")
              : t("settings.security.mfa_disabled", "Disabled")}
          </span>
        </div>

        <p className="text-xs text-[var(--um-ink-secondary)]">
          {t(
            "settings.security.mfa_desc",
            "Protect webmail sign-in with an authenticator app. Mail/DAV clients use app passwords below.",
          )}
        </p>

        {mfaError && (
          <div className="px-3 py-2.5 bg-[var(--um-danger-fill-soft)] border border-[var(--um-danger-border)] rounded-lg text-[var(--um-danger-text)] text-xs">
            {mfaError}
          </div>
        )}

        {mfaRecoveryCodes.length > 0 && (
          <div className="p-3 rounded-lg border border-[var(--um-warning-border)] bg-[var(--um-warning-fill-soft)] space-y-2">
            <p className="text-xs font-semibold text-[var(--um-ink)]">
              {t(
                "settings.security.mfa_recovery_save",
                "Save these one-time recovery codes now (shown once):",
              )}
            </p>
            <div className="grid grid-cols-2 gap-1 font-mono text-xs tabular-nums">
              {mfaRecoveryCodes.map((code) => (
                <code
                  key={code}
                  className="px-2 py-1 rounded-md bg-[var(--um-ground)]"
                >
                  {code}
                </code>
              ))}
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() =>
                void navigator.clipboard?.writeText(mfaRecoveryCodes.join("\n"))
              }
              className="h-auto px-2.5 py-1 text-xs font-normal border-[var(--um-border-strong)] bg-[var(--um-surface)] gap-1"
            >
              <Copy className="w-3 h-3" />
              <span>{t("settings.security.copy_codes", "Copy codes")}</span>
            </Button>
          </div>
        )}

        {!mfaEnabled && !mfaEnrollSecret && (
          <Button
            data-testid="btn-enroll-mailbox-mfa"
            type="button"
            size="sm"
            disabled={mfaBusy}
            onClick={async () => {
              try {
                setMfaBusy(true);
                setMfaError(null);
                const res = await enrollMailboxMFA();
                setMfaEnrollSecret(res.secret);
                setMfaEnrollUri(res.otpauth_url);
              } catch (err: unknown) {
                setMfaError(err instanceof Error ? err.message : String(err));
              } finally {
                setMfaBusy(false);
              }
            }}
            className={wsBtnPrimarySm}
          >
            {t("settings.security.mfa_enroll_btn", "Enable 2FA")}
          </Button>
        )}

        {!mfaEnabled && mfaEnrollSecret && (
          <div className="space-y-2.5 pt-1">
            <div className="p-3 rounded-lg bg-[var(--um-ground)] border border-[var(--um-border)] text-xs space-y-1">
              <div className="font-semibold text-[var(--um-ink)]">
                {t("settings.security.mfa_setup_key", "Setup Key")}
              </div>
              <code className="block font-mono break-all select-all">
                {mfaEnrollSecret}
              </code>
              {mfaEnrollUri && (
                <code className="block text-[11px] text-[var(--um-ink-secondary)] break-all select-all">
                  {mfaEnrollUri}
                </code>
              )}
            </div>
            <div className="flex items-center gap-2">
              <Input
                type="text"
                inputMode="numeric"
                maxLength={6}
                value={mfaVerifyCode}
                onChange={(e) => setMfaVerifyCode(e.target.value)}
                placeholder="123456"
                className={cn(wsInputSm, "w-32 tabular-nums")}
              />
              <Button
                type="button"
                size="sm"
                disabled={mfaBusy || !mfaVerifyCode.trim()}
                onClick={async () => {
                  try {
                    setMfaBusy(true);
                    setMfaError(null);
                    const res = await verifyEnrollMailboxMFA(
                      mfaVerifyCode.trim(),
                    );
                    setMfaEnabled(res.mfa_enabled);
                    setMfaRecoveryCodes(res.recovery_codes || []);
                    setRecoveryRemaining((res.recovery_codes || []).length);
                    setMfaEnrollSecret(null);
                    setMfaEnrollUri(null);
                    setMfaVerifyCode("");
                  } catch (err: unknown) {
                    setMfaError(
                      err instanceof Error ? err.message : String(err),
                    );
                  } finally {
                    setMfaBusy(false);
                  }
                }}
                className={wsBtnPrimarySm}
              >
                {t("settings.security.mfa_verify_btn", "Verify & Activate")}
              </Button>
            </div>
          </div>
        )}

        {mfaEnabled && (
          <div className="space-y-2 pt-1">
            <div className="text-xs text-[var(--um-ink-secondary)] tabular-nums">
              {t(
                "settings.security.mfa_recovery_left",
                "Recovery codes remaining: {{count}}",
                {
                  count: recoveryRemaining,
                },
              )}
            </div>
            <div className="flex items-center gap-2">
              <Input
                type="text"
                value={mfaDisableCode}
                onChange={(e) => setMfaDisableCode(e.target.value)}
                placeholder={t(
                  "settings.security.mfa_disable_ph",
                  "6-digit code or recovery code",
                )}
                className={cn(wsInputSm, "max-w-xs flex-1 tabular-nums")}
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={mfaBusy || !mfaDisableCode.trim()}
                onClick={async () => {
                  try {
                    setMfaBusy(true);
                    setMfaError(null);
                    const res = await disableMailboxMFA(mfaDisableCode.trim());
                    setMfaEnabled(res.mfa_enabled);
                    setMfaDisableCode("");
                    setMfaRecoveryCodes([]);
                    setRecoveryRemaining(0);
                  } catch (err: unknown) {
                    setMfaError(
                      err instanceof Error ? err.message : String(err),
                    );
                  } finally {
                    setMfaBusy(false);
                  }
                }}
                className={wsBtnDangerOutline}
              >
                {t("settings.security.mfa_disable_btn", "Disable 2FA")}
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Client App Passwords */}
      <div
        data-testid="mailbox-app-passwords-card"
        className={cn(vellumCard, "space-y-3 p-5")}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h4 className="text-sm font-semibold tracking-[-0.01em] text-[var(--um-ink)]">
              {t("settings.security.app_pw_title", "Client App Passwords")}
            </h4>
            <p className="text-xs text-[var(--um-ink-secondary)] mt-0.5">
              {t(
                "settings.security.app_pw_desc",
                "Generate revocable per-device passwords for IMAP, SMTP, CalDAV, CardDAV, and ActiveSync.",
              )}
            </p>
          </div>
          {inRouter ? (
            <Link
              to="/guides/clients"
              data-testid="link-client-guides"
              className="inline-flex items-center gap-1 text-xs font-medium text-[var(--um-ink)] underline underline-offset-4 shrink-0"
            >
              <span>{t("webmail_next.client_guides", "Client Guides")}</span>
              <ExternalLink className="w-3 h-3" />
            </Link>
          ) : (
            <a
              href="/guides/clients"
              data-testid="link-client-guides"
              className="inline-flex items-center gap-1 text-xs font-medium text-[var(--um-ink)] underline underline-offset-4 shrink-0"
            >
              <span>{t("webmail_next.client_guides", "Client Guides")}</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          )}
        </div>

        {appError && (
          <div className="px-3 py-2.5 bg-[var(--um-danger-fill-soft)] border border-[var(--um-danger-border)] rounded-lg text-[var(--um-danger-text)] text-xs">
            {appError}
          </div>
        )}

        {newAppSecret && (
          <div className="p-3 rounded-lg border border-[var(--um-success-border)] bg-[var(--um-success-fill)] space-y-1.5">
            <div className="text-xs font-semibold text-[var(--um-ink)]">
              {t(
                "settings.security.app_pw_once",
                "Copy this app password now (it will not be shown again):",
              )}
            </div>
            <div className="flex items-center gap-2">
              <code className="flex-1 px-2 py-1 rounded-md bg-[var(--um-ground)] font-mono text-xs select-all break-all">
                {newAppSecret}
              </code>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() =>
                  void navigator.clipboard?.writeText(newAppSecret)
                }
                className={wsBtnSecondarySm}
              >
                <Copy className="h-3.5 w-3.5" />
                <span>{t("common.copy", "Copy")}</span>
              </Button>
            </div>
          </div>
        )}

        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!appName.trim() || !appCurrentPassword) return;
            try {
              setAppBusy(true);
              setAppError(null);
              const res = await createMailboxAppPassword({
                name: appName.trim(),
                current_password: appCurrentPassword,
              });
              setNewAppSecret(res.secret);
              setAppName("");
              setAppCurrentPassword("");
              await loadSecurityExtras();
            } catch (err: unknown) {
              setAppError(err instanceof Error ? err.message : String(err));
            } finally {
              setAppBusy(false);
            }
          }}
          className="flex flex-col gap-2 sm:flex-row"
        >
          <Input
            data-testid="input-app-password-name"
            type="text"
            value={appName}
            onChange={(e) => setAppName(e.target.value)}
            placeholder={t(
              "settings.security.app_pw_name_ph",
              "Device name (e.g. Mac Mail)",
            )}
            required
            className={cn(wsInputSm, "flex-1")}
          />
          <Input
            data-testid="input-app-password-current-password"
            type="password"
            autoComplete="current-password"
            value={appCurrentPassword}
            onChange={(e) => setAppCurrentPassword(e.target.value)}
            placeholder={t(
              "settings.security.current_password",
              "Current Password",
            )}
            aria-label={t(
              "settings.security.current_password",
              "Current Password",
            )}
            required
            className={cn(wsInputSm, "flex-1")}
          />
          <Button
            data-testid="btn-create-app-password"
            type="submit"
            size="sm"
            disabled={appBusy || !appName.trim() || !appCurrentPassword}
            className={wsBtnPrimarySm}
          >
            <Plus className="h-3.5 w-3.5" />
            <span>{t("settings.security.app_pw_create", "Generate")}</span>
          </Button>
        </form>

        {appPasswords.length > 0 && (
          <div className="divide-y divide-[var(--um-border)] border-t border-[var(--um-border)]">
            {appPasswords.map((ap) => (
              <div
                key={ap.id}
                className="flex items-center justify-between gap-3 py-3 text-xs"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="text-[13px] font-semibold text-[var(--um-ink)]">
                      {ap.name}
                    </span>
                    <code className="inline-flex items-center rounded-[var(--um-radius-sm)] border border-[var(--um-border)] bg-[var(--um-surface-muted)] px-1.5 py-0.5 font-mono text-[11.5px] leading-4 text-[var(--um-ink-secondary)] tabular-nums">
                      {ap.prefix}...
                    </code>
                    {ap.revoked_at && (
                      <span className={wsBadgeDanger}>
                        {t("settings.security.app_pw_revoked", "Revoked")}
                      </span>
                    )}
                  </div>
                  <div className="text-[11.5px] text-[var(--um-ink-muted)] tabular-nums">
                    {formatFullDate(ap.created_at, i18n.language)}
                    {ap.last_used_at
                      ? ` · ${t("settings.security.app_pw_last_used", "Last used")}: ${formatFullDate(ap.last_used_at, i18n.language)}`
                      : ""}
                  </div>
                </div>
                {!ap.revoked_at && (
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    onClick={async () => {
                      await revokeMailboxAppPassword(ap.id);
                      await loadSecurityExtras();
                    }}
                    className={cn(
                      wsIconBtn,
                      "hover:text-[var(--um-danger-text)]",
                    )}
                    aria-label={t("settings.security.app_pw_revoke", "Revoke")}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
