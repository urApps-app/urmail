import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Clock } from "lucide-react";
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

export function ReminderPolicy() {
  const { t } = useTranslation();
  const errorMessage = useApiErrorMessage();
  const [days, setDays] = useState("7,3,1,0");
  const [loaded, setLoaded] = useState(false);
  const [notice, setNotice] = useState<{
    variant: "info" | "destructive";
    text: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    request<{ days: number[] }>("/api/v1/notifications/reminder-policy", {
      signal: controller.signal,
    })
      .then((value) => {
        if (!controller.signal.aborted) {
          setDays(value.days.join(","));
          setLoaded(true);
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) {
          setNotice({ variant: "destructive", text: errorMessage(error) });
          setLoaded(true);
        }
      });
    return () => controller.abort();
  }, [errorMessage]);

  return (
    <Card className="max-w-2xl bg-[var(--console-surface,var(--card))] border-[var(--console-border,var(--border))] shadow-[var(--console-shadow-card,none)] console-view-enter">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <Clock className="h-4 w-4 text-[var(--console-ink-secondary,var(--muted-foreground))]" />
          {t("notify.tab_reminders", { defaultValue: "提醒策略" })}
        </CardTitle>
        <CardDescription>{t("notify.policy.help")}</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (busy || !loaded) return;
            const values =
              days.trim() === ""
                ? []
                : days.split(",").map((value) => value.trim());
            if (
              values.length > 16 ||
              values.some(
                (value) =>
                  !/^\d{1,3}$/.test(String(value)) || Number(value) > 365,
              )
            ) {
              setNotice({
                variant: "destructive",
                text: t("notify.policy.invalid"),
              });
              return;
            }
            setBusy(true);
            setNotice(null);
            request<{ days: number[] }>(
              "/api/v1/notifications/reminder-policy",
              {
                method: "PUT",
                body: { days: values.map(Number) },
              },
            )
              .then((value) => {
                setDays(value.days.join(","));
                setNotice({ variant: "info", text: t("notify.policy.saved") });
              })
              .catch((error: unknown) =>
                setNotice({
                  variant: "destructive",
                  text: errorMessage(error),
                }),
              )
              .finally(() => setBusy(false));
          }}
        >
          <label className="block space-y-1.5 text-xs font-medium">
            <span className="text-[var(--console-ink-secondary,var(--muted-foreground))]">
              {t("notify.policy.days")}
            </span>
            <Input
              value={days}
              onChange={(event) => setDays(event.target.value)}
              placeholder="7,3,1,0"
              disabled={!loaded || busy}
              className="h-9 max-w-sm font-mono tabular-nums"
            />
          </label>

          {notice && (
            <InlineAlert
              variant={
                notice.variant === "destructive" ? "destructive" : "info"
              }
              message={<span role="status">{notice.text}</span>}
            />
          )}

          <Button
            size="sm"
            className="h-9 px-4 console-press"
            disabled={!loaded || busy}
            type="submit"
          >
            {t("notify.policy.save")}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
