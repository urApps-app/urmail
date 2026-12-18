import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { mailboxRequest } from "@/features/mailbox/mailbox-api";
import {
  wsBtnPrimarySm,
  wsBtnSecondarySm,
} from "@/features/workspace/components/vellum";

interface Preview {
  subject: string;
  from: string;
  to: string[] | null;
  cc: string[] | null;
  old_bcc: string[] | null;
  bcc: string[] | null;
  send_at: string;
  proof: string;
}

function localTime(value: string) {
  const date = new Date(value);
  if (!(date.getTime() > Date.now() + 60000)) return "";
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 19);
}

export function ScheduleReview({
  id,
  busy,
  close,
  change,
}: {
  id: number;
  busy: boolean;
  close: () => void;
  change: (action: () => Promise<unknown>) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [time, setTime] = useState<string>();
  const labels = {
    from: t("webmail_next.review_from"),
    to: t("webmail_next.review_to"),
    cc: t("webmail_next.review_cc"),
    old_bcc: t("webmail_next.review_old_bcc"),
    bcc: t("webmail_next.review_bcc"),
  };
  const path = `/api/v1/mailbox/scheduled-sends/${id}/review`;
  const preview = useQuery({
    queryKey: ["schedule-review", id],
    queryFn: ({ signal }) =>
      mailboxRequest<Preview>(path, { method: "POST", body: {}, signal }),
    retry: false,
    gcTime: 0,
    staleTime: Infinity,
  });
  const item = preview.data;
  const value = time ?? (item ? localTime(item.send_at) : "");
  return (
    <div
      className="space-y-2 break-words"
      role="group"
      aria-label={t("webmail_next.schedule_review_title")}
    >
      {preview.isError && (
        <p role="alert">{t("webmail_next.review_load_failed")}</p>
      )}
      {item && (
        <>
          <strong>{item.subject || t("webmail_next.no_subject")}</strong>
          <dl>
            {(["from", "to", "cc", "old_bcc", "bcc"] as const).map((key) => (
              <div key={key}>
                <dt className="inline font-medium">{labels[key]} </dt>
                <dd className="inline">
                  <bdi>
                    {key === "from" ? item.from : item[key]?.join(", ") || "—"}
                  </bdi>
                </dd>
              </div>
            ))}
          </dl>
          <label className="block">
            {t("webmail_next.review_time")}{" "}
            <input
              type="datetime-local"
              step={1}
              required
              value={value}
              disabled={busy}
              onChange={(event) => setTime(event.target.value)}
            />
          </label>
          <button
            type="button"
            className={wsBtnPrimarySm}
            disabled={busy || !(new Date(value).getTime() > Date.now() + 5000)}
            onClick={() =>
              void change(() =>
                mailboxRequest(path, {
                  method: "POST",
                  body: {
                    confirm: true,
                    proof: item.proof,
                    send_at: new Date(value).toISOString(),
                  },
                }),
              )
            }
          >
            {t("webmail_next.review_confirm")}
          </button>
        </>
      )}
      <button
        type="button"
        className={wsBtnSecondarySm}
        disabled={busy}
        onClick={close}
      >
        {t("common.close")}
      </button>
    </div>
  );
}
