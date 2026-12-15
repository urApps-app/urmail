import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { ChevronDown, ShieldAlert, ShieldCheck } from "lucide-react";
import { formatH23DateTime } from "@/lib/format-h23";
import type { MessageDetail } from "./mailbox-api";

type Props = {
  authentication: MessageDetail["authentication"];
  score?: number;
  riskLevel?: MessageDetail["risk_level"];
  indicators?: MessageDetail["indicators"];
};

export function isHighPhishingRisk(
  score: number | undefined,
  level: Props["riskLevel"],
) {
  return score !== undefined
    ? score >= 0.6
    : level === "high" || level === "critical";
}

const POPOVER_WIDTH = 288;
const VIEWPORT_MARGIN = 12;

export function MailboxSecurityDetails({
  authentication,
  score,
  riskLevel,
  indicators,
}: Props) {
  const { t } = useTranslation();
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(
    null,
  );
  const containerRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const updatePosition = useCallback(() => {
    const trigger = buttonRef.current;
    if (!trigger || typeof window === "undefined") return;
    const rect = trigger.getBoundingClientRect();
    const maxLeft = Math.max(
      VIEWPORT_MARGIN,
      window.innerWidth - POPOVER_WIDTH - VIEWPORT_MARGIN,
    );
    const left = Math.min(Math.max(VIEWPORT_MARGIN, rect.left), maxLeft);
    const top = Math.min(rect.bottom + 6, window.innerHeight - VIEWPORT_MARGIN);
    setCoords({ top, left });
  }, []);

  useLayoutEffect(() => {
    if (!expanded) {
      setCoords(null);
      return;
    }
    updatePosition();
  }, [expanded, updatePosition]);

  useEffect(() => {
    if (!expanded) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (
        target &&
        !containerRef.current?.contains(target) &&
        !popoverRef.current?.contains(target)
      ) {
        setExpanded(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setExpanded(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [expanded, updatePosition]);

  const record =
    authentication?.source === "urmail-receive-dkim"
      ? authentication
      : undefined;
  const reason =
    record?.reason ??
    (authentication?.reason === "receive_proof_invalid" ||
    authentication?.reason === "receive_proof_content_changed"
      ? authentication.reason
      : "receive_proof_missing");
  const highRisk = isHighPhishingRisk(score, riskLevel);
  const failed = record?.status === "fail";
  const proofProblem =
    reason === "receive_proof_content_changed" ||
    reason === "receive_proof_invalid";
  const warnings: string[] = [];
  if (failed) warnings.push(t("page.webmail.auth_dkim_fail"));
  else if (proofProblem) warnings.push(t(`page.webmail.auth_reason_${reason}`));
  if (highRisk) warnings.push(t("page.webmail.security_high_risk"));
  const alert = warnings.length > 0;
  const label = alert
    ? warnings.join(" · ")
    : t(
        record?.status === "pass"
          ? "page.webmail.auth_dkim_pass"
          : "page.webmail.auth_details",
      );
  const detailRiskLevel = highRisk
    ? riskLevel === "critical"
      ? "critical"
      : "high"
    : riskLevel === "low" || riskLevel === "medium"
      ? riskLevel
      : undefined;

  const popoverNode =
    expanded && typeof document !== "undefined"
      ? createPortal(
          <div
            ref={popoverRef}
            id={id}
            data-testid="security-details-popover"
            style={{
              top: coords ? `${coords.top}px` : undefined,
              left: coords ? `${coords.left}px` : undefined,
            }}
            className="ws-popover-in ws-mail-glass fixed z-[60] w-72 max-w-[calc(100vw-1.5rem)] space-y-1 rounded-xl p-2.5 text-xs text-[var(--um-ink-secondary)] break-words"
          >
            {record && (
              <div>
                <div>{t("page.webmail.auth_receiver_source")}</div>
                <div>{t(`page.webmail.auth_dkim_${record.status}`)}</div>
                {record.domain && (
                  <div>
                    {t("page.webmail.auth_domain")} · {record.domain}
                  </div>
                )}
                {record.checked_at && (
                  <div>
                    {t("page.webmail.auth_checked_at")} ·{" "}
                    <time dateTime={record.checked_at}>
                      {formatH23DateTime(record.checked_at)}
                    </time>
                  </div>
                )}
              </div>
            )}
            <div>
              {t(`page.webmail.auth_reason_${reason}`, {
                defaultValue: t("page.webmail.auth_dkim_unknown"),
              })}
            </div>
            <div>{t("page.webmail.auth_spf_unknown")}</div>
            {detailRiskLevel && (
              <div>{t(`page.webmail.security_risk_${detailRiskLevel}`)}</div>
            )}
            {indicators && indicators.length > 0 && (
              <ul className="list-disc list-inside">
                {indicators.map((indicator, i) => (
                  <li key={i}>
                    {t(`page.webmail.security_indicator_${indicator.type}`, {
                      defaultValue: t("page.webmail.security_indicator_other"),
                    })}
                    {indicator.evidence && ` · ${indicator.evidence}`}
                  </li>
                ))}
              </ul>
            )}
          </div>,
          document.body,
        )
      : null;

  return (
    <div ref={containerRef} className="relative inline-block min-w-0 text-xs">
      <button
        ref={buttonRef}
        type="button"
        data-testid="security-badge-button"
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => setExpanded(!expanded)}
        className={`inline-flex items-center gap-1 rounded-[var(--um-radius-sm)] px-2 py-0.5 transition-colors ws-press focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)] ${
          alert
            ? "border border-[var(--um-danger-border)] bg-[var(--um-danger-fill-soft)] text-destructive font-semibold"
            : record?.status === "pass"
              ? "border border-[var(--um-success-border)] bg-[var(--um-success-fill)] text-[var(--um-success-text)] font-medium"
              : "text-[var(--um-ink-secondary)] hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)]"
        }`}
      >
        {alert ? (
          <ShieldAlert className="size-3.5" aria-hidden />
        ) : record?.status === "pass" ? (
          <ShieldCheck className="size-3.5" aria-hidden />
        ) : null}
        {label}
        <ChevronDown
          className={`size-3 transition-transform duration-150 ${expanded ? "rotate-180" : ""}`}
          aria-hidden
        />
      </button>
      {popoverNode}
    </div>
  );
}
