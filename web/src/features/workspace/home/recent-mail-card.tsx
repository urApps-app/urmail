import { Link } from "react-router-dom";
import { Mail } from "lucide-react";
import { hasFlag, type MessageSummary } from "@/features/mailbox/mailbox-api";
import { popoutReadPath } from "@/features/mail/popout-url";
import {
  MAIL_POPOUT_READ_TARGET,
  tryOpenMailPopoutFromClick,
} from "@/features/mail/popout-window";
import { toast } from "@/components/ui/toast";
import type { CoreHomeWidgetDefinition } from "@/features/workspace/home/workspace-home-widgets";
import { cn } from "@/lib/utils";
import {
  formatMessageTime,
  formatSenderName,
  ListSkeleton,
  PaperCard,
  rowLinkClass,
  SectionError,
  WidgetEmptyState,
  type HomeTFn,
} from "./home-widget-chrome";

export function makeRecentMailWidget(input: {
  messages: MessageSummary[];
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  inboxFolderEnc: string;
  t: HomeTFn;
}): CoreHomeWidgetDefinition {
  const { messages, loading, error, onRetry, inboxFolderEnc, t } = input;
  return {
    id: "core:unread-mail",
    titleKey: "workspace.home.section_recent_mail",
    icon: <Mail className="h-3.5 w-3.5" />,
    defaultSize: "2x1",
    defaultEnabled: true,
    defaultConfig: { limit: 7, unread_only: false },
    configSchema: {
      type: "object",
      properties: {
        limit: {
          type: "number",
          title_key: "workspace.home.widget_opt_limit",
          minimum: 1,
          maximum: 20,
          default: 7,
        },
        unread_only: {
          type: "boolean",
          title_key: "workspace.home.widget_opt_unread_only",
          default: false,
        },
      },
    },
    render: ({ config }) => {
      const limit =
        typeof config.limit === "number" && config.limit > 0
          ? Math.min(20, config.limit)
          : 7;
      const unreadOnly = Boolean(config.unread_only);
      const filteredMsgs = (
        unreadOnly
          ? messages.filter((m) => !hasFlag(m.flags, "\\Seen"))
          : messages
      ).slice(0, limit);

      return (
        <PaperCard
          testId="section-recent-mail"
          title={t("workspace.home.section_recent_mail")}
          linkTo="/workspace/mail"
          linkLabel={t("workspace.home.view_all")}
        >
          {loading ? (
            <ListSkeleton rows={4} />
          ) : error ? (
            <SectionError testId="recent-mail-error" onRetry={onRetry} />
          ) : filteredMsgs.length === 0 ? (
            <WidgetEmptyState
              icon={<Mail className="h-5 w-5" />}
              title={t("workspace.home.empty_mail")}
            />
          ) : (
            <ul>
              {filteredMsgs.map((msg) => {
                const isUnread = !hasFlag(msg.flags, "\\Seen");
                const sender = formatSenderName(msg.from) || "—";
                const subject =
                  msg.subject?.trim() || t("workspace.home.no_subject");
                const folderEnc = msg.folder_enc || inboxFolderEnc;
                const readUrl = popoutReadPath(folderEnc, msg.uid);
                return (
                  <li
                    key={`${folderEnc}-${msg.uid}`}
                    className="border-b border-[var(--um-border)] last:border-b-0"
                  >
                    <a
                      href={readUrl}
                      data-testid={`recent-mail-item-${msg.uid}`}
                      className={cn(rowLinkClass, "items-baseline gap-3.5")}
                      onClick={(event) => {
                        if (
                          tryOpenMailPopoutFromClick(
                            event,
                            readUrl,
                            MAIL_POPOUT_READ_TARGET,
                          ) === "blocked"
                        ) {
                          toast({
                            title: t("webmail_next.popout_blocked", {
                              defaultValue:
                                "Allow pop-up windows to open mail in a new window",
                            }),
                            variant: "warning",
                          });
                        }
                      }}
                    >
                      <div className="min-w-0 flex-1">
                        <div
                          className={cn(
                            "flex items-center gap-[7px] text-[13px]",
                            isUnread
                              ? "font-semibold text-[var(--um-ink)]"
                              : "font-normal text-[var(--um-ink-secondary)]",
                          )}
                        >
                          {isUnread && (
                            <span
                              aria-hidden="true"
                              className="h-[7px] w-[7px] shrink-0 rounded-full bg-[var(--brand-primary)]"
                            />
                          )}
                          <span className="truncate">{sender}</span>
                        </div>
                        <p className="mt-0.5 truncate text-[13.5px] text-[var(--um-ink-secondary)]">
                          {subject}
                        </p>
                      </div>
                      <span className="shrink-0 whitespace-nowrap text-[11.5px] tabular-nums text-[var(--um-ink-muted)]">
                        {formatMessageTime(
                          msg.date || msg.received_date || msg.internal_date,
                        )}
                      </span>
                    </a>
                  </li>
                );
              })}
            </ul>
          )}
        </PaperCard>
      );
    },
  };
}
