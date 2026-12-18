import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  getMailboxRules,
  saveMailboxRules,
  type MailboxRulesView,
  type MailboxVacation,
} from "@/features/mailbox/mailbox-api";
import { cn } from "@/lib/utils";
import {
  vellumCard,
  wsBtnPrimary,
  wsInput,
  wsSkeleton,
} from "@/features/workspace/components/vellum";
import {
  Palmtree,
  Calendar,
  Save,
  CheckCircle2,
  AlertCircle,
  Clock,
} from "lucide-react";

interface VacationSectionProps {
  onVacationUpdated?: () => void;
  hideHeader?: boolean;
}

function isoToLocalDateInput(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function localDateInputToIso(dateStr: string, endOfDay: boolean): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  if (!y || !m || !d) return new Date(dateStr).toISOString();
  const dt = endOfDay
    ? new Date(y, m - 1, d, 23, 59, 59, 999)
    : new Date(y, m - 1, d, 0, 0, 0, 0);
  return dt.toISOString();
}

export function VacationSection({
  onVacationUpdated,
  hideHeader = false,
}: VacationSectionProps) {
  const { t } = useTranslation();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [success, setSuccess] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [rulesView, setRulesView] = useState<MailboxRulesView | null>(null);

  const [enabled, setEnabled] = useState(false);
  const [indefinite, setIndefinite] = useState(false);
  const [from, setFrom] = useState("");
  const [until, setUntil] = useState("");
  const [subject, setSubject] = useState("");
  const [message, setMessage] = useState("");
  const [days, setDays] = useState(1);

  const before = rulesView?.rules?.vacation;
  const modified =
    enabled !== (before?.enabled ?? false) ||
    indefinite !== Boolean(before?.indefinite) ||
    (!indefinite &&
      (from !== isoToLocalDateInput(before?.from) ||
        until !== isoToLocalDateInput(before?.until))) ||
    subject !== (before?.subject ?? "") ||
    message !== (before?.message ?? "") ||
    days !== (before?.days || 1);
  useUnsavedChanges(
    !!modified || saving,
    t(
      saving
        ? "workspace.settings.in_progress"
        : "workspace.settings.discard_changes",
    ),
  );
  const loadData = async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await getMailboxRules();
      setRulesView(res);
      const vac = res.rules?.vacation;
      if (vac) {
        setEnabled(vac.enabled || false);
        setIndefinite(Boolean(vac.indefinite));
        setFrom(isoToLocalDateInput(vac.from));
        setUntil(isoToLocalDateInput(vac.until));
        setSubject(vac.subject || "");
        setMessage(vac.message || "");
        setDays(vac.days || 1);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(
        msg ||
          t("settings.vacation.err_fetch", "Failed to load vacation rules."),
      );
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rulesView) return;

    try {
      setSaving(true);
      setError(null);
      setSuccess(false);

      const updatedVacation: MailboxVacation = {
        enabled,
        indefinite,
        from:
          !indefinite && from ? localDateInputToIso(from, false) : undefined,
        until:
          !indefinite && until ? localDateInputToIso(until, true) : undefined,
        subject,
        message,
        days,
      };

      const res = await saveMailboxRules({
        rules: {
          ...rulesView.rules,
          vacation: updatedVacation,
        },
        confirmed: true,
        expected_version: rulesView.version,
      });

      setRulesView({
        ...rulesView,
        rules: { ...rulesView.rules, vacation: updatedVacation },
        version: res.version,
        state: res.state,
      });
      setSuccess(true);
      onVacationUpdated?.();
      setTimeout(() => setSuccess(false), 3000);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(
        msg ||
          t(
            "settings.vacation.err_save",
            "Failed to save vacation autoresponder.",
          ),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6" data-testid="vacation-section">
      {!hideHeader && (
        <div className="border-b border-[var(--um-border)] pb-4">
          <h3 className="text-base font-semibold text-[var(--um-ink)] flex items-center gap-2">
            <Palmtree className="w-5 h-5 text-[var(--um-ink-secondary)]" />
            <span>
              {t("settings.vacation.title", "Vacation Autoresponder")}
            </span>
          </h3>
          <p className="text-xs text-[var(--um-ink-secondary)] mt-1">
            {t(
              "settings.vacation.subtitle",
              "Automatically send an out-of-office autoreply during holidays or leave.",
            )}
          </p>
        </div>
      )}

      {loading ? (
        <div className="space-y-3">
          <div className={cn(wsSkeleton, "h-56 w-full")} />
        </div>
      ) : (
        <form onSubmit={handleSave} className="space-y-5">
          {error && (
            <div className="p-3 bg-[var(--um-danger-fill-soft)] border border-[var(--um-danger-border)] rounded-lg text-[var(--um-danger-text)] text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {success && (
            <div className="p-3 bg-[var(--um-success-fill)] border border-[var(--um-success-border)] rounded-lg text-[var(--um-color-success)] text-xs flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 text-[var(--um-success-text)]" />
              <span>
                {t(
                  "settings.vacation.saved_success",
                  "Vacation autoresponder saved successfully!",
                )}
              </span>
            </div>
          )}

          <div className={cn(vellumCard, "overflow-hidden")}>
            {/* Master Toggle */}
            <div className="flex items-center justify-between gap-3 border-b border-[var(--um-border)] p-5">
              <div>
                <span className="text-[13px] font-semibold text-[var(--um-ink)]">
                  {t(
                    "settings.vacation.enable_toggle",
                    "Enable Vacation Autoresponder",
                  )}
                </span>
                <p className="mt-0.5 text-xs text-[var(--um-ink-secondary)]">
                  {enabled
                    ? t(
                        "settings.vacation.status_active",
                        "Autoresponder is currently armed and answering inbound messages.",
                      )
                    : t(
                        "settings.vacation.status_inactive",
                        "Autoresponder is off.",
                      )}
                </p>
              </div>
              <label className="relative inline-flex cursor-pointer items-center">
                <input
                  data-testid="vacation-switch"
                  type="checkbox"
                  checked={enabled}
                  onChange={(e) => setEnabled(e.target.checked)}
                  className="peer sr-only"
                />
                <div className="h-6 w-11 rounded-full bg-[var(--um-border-strong)] transition-colors after:absolute after:top-[2px] after:left-[2px] after:h-5 after:w-5 after:rounded-full after:border after:border-[var(--um-border)] after:bg-[var(--um-surface)] after:transition-all after:content-[''] peer-checked:bg-[var(--um-cta)] peer-checked:after:translate-x-full peer-checked:after:border-transparent peer-focus-visible:outline-none peer-focus-visible:ring-2 peer-focus-visible:ring-[var(--brand-primary)]" />
              </label>
            </div>

            <div
              className={`p-5 space-y-4 transition-opacity ${
                enabled ? "opacity-100" : "opacity-40 pointer-events-none"
              }`}
            >
              {/* Indefinite Toggle */}
              <label className="flex items-center gap-2 text-xs text-[var(--um-ink-emphasis)] cursor-pointer">
                <Checkbox
                  data-testid="checkbox-vacation-indefinite"
                  checked={indefinite}
                  onCheckedChange={(checked) => setIndefinite(checked === true)}
                />
                <span>
                  {t(
                    "settings.vacation.indefinite_label",
                    "Run indefinitely until manually turned off",
                  )}
                </span>
              </label>

              {/* Date Range Fields */}
              {!indefinite && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-[var(--um-ink-emphasis)] mb-1 flex items-center gap-1">
                      <Calendar className="w-3.5 h-3.5 text-[var(--um-ink-secondary)]" />
                      <span>
                        {t("settings.vacation.start_date", "Start Date")}
                      </span>
                    </label>
                    <Input
                      data-testid="input-vacation-from"
                      type="date"
                      value={from}
                      onChange={(e) => setFrom(e.target.value)}
                      className={wsInput}
                    />
                  </div>

                  <div>
                    <label className="mb-1 flex items-center gap-1 text-xs font-semibold text-[var(--um-ink-emphasis)]">
                      <Calendar className="h-3.5 w-3.5 text-[var(--um-ink-secondary)]" />
                      <span>{t("settings.vacation.end_date", "End Date")}</span>
                    </label>
                    <Input
                      data-testid="input-vacation-until"
                      type="date"
                      value={until}
                      onChange={(e) => setUntil(e.target.value)}
                      className={wsInput}
                    />
                  </div>
                </div>
              )}

              {/* Response Subject */}
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--um-ink-emphasis)]">
                  {t("settings.vacation.subject", "Response Subject")}
                </label>
                <Input
                  data-testid="input-vacation-subject"
                  type="text"
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  placeholder={t(
                    "settings.vacation.default_subject",
                    "Out of Office: Thank you for your email",
                  )}
                  className={wsInput}
                />
              </div>

              {/* Message Body */}
              <div>
                <label className="mb-1 block text-xs font-semibold text-[var(--um-ink-emphasis)]">
                  {t("settings.vacation.message", "Auto-reply Message")}
                </label>
                <textarea
                  data-testid="textarea-vacation-message"
                  value={message}
                  onChange={(e) => setMessage(e.target.value)}
                  rows={4}
                  placeholder={t(
                    "settings.vacation.default_message",
                    "I am out of the office with limited access to email. I will respond to your message upon my return.",
                  )}
                  className="w-full rounded-[var(--um-radius-md)] border border-[var(--um-border-strong)] bg-[var(--um-surface)] p-3 text-[13px] text-[var(--um-ink)] placeholder:text-[var(--um-ink-muted)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]"
                />
              </div>

              {/* Response Frequency (days) */}
              <div>
                <label className="mb-1 flex items-center gap-1 text-xs font-semibold text-[var(--um-ink-emphasis)]">
                  <Clock className="h-3.5 w-3.5 text-[var(--um-ink-secondary)]" />
                  <span>
                    {t(
                      "settings.vacation.days_interval",
                      "Reply Interval (Days)",
                    )}
                  </span>
                </label>
                <Input
                  data-testid="input-vacation-days"
                  type="number"
                  min={1}
                  max={30}
                  value={days}
                  onChange={(e) => setDays(Number(e.target.value))}
                  className={cn(wsInput, "w-24 tabular-nums")}
                />
                <p className="text-xs text-[var(--um-ink-secondary)] mt-1">
                  {t(
                    "settings.vacation.days_hint",
                    "Number of days before sending another auto-reply to the same sender.",
                  )}
                </p>
              </div>
            </div>
          </div>

          <Button
            data-testid="btn-save-vacation"
            type="submit"
            size="sm"
            disabled={saving}
            className={wsBtnPrimary}
          >
            <Save className="w-3.5 h-3.5" />
            <span>
              {saving
                ? t("common.saving", "Saving...")
                : t("settings.vacation.save_btn", "Save Vacation Settings")}
            </span>
          </Button>
        </form>
      )}
    </div>
  );
}
