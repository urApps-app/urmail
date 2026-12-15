import {
  vellumNavItem,
  vellumNavItemActive,
} from "@/features/workspace/components/vellum";
import { workspaceKeys } from "@/lib/query/workspace-keys";
import { type ReactElement, type ReactNode, useEffect, useState } from "react";
import {
  useQuery,
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  AlertOctagon,
  Archive,
  ArrowLeft,
  Bookmark,
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  Forward,
  Inbox,
  Mail,
  MailOpen,
  Paperclip,
  Pin,
  Reply,
  Send,
  Tag,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { sanitizeHtmlMail } from "@/features/mailbox/sanitize-html-mail";
import type { MailboxAddress } from "@/features/mailbox/mailbox-api";
import {
  getExternalCategoryHeaderLabel,
  groupExternalFolders,
  localizeExternalFolder,
  type ExternalFolderRole,
  type NormalizedExternalFolder,
} from "../lib/folder-names";
import { avatarInitial } from "../lib/avatar-initial";
import { formatFullDate, formatListDate } from "../lib/format-list-date";
import type { DensityMode } from "../types";
import { WebmailEmptyState } from "./webmail-empty-state";
import {
  getAccountColorClass,
  mergeMailFeeds,
  parseSourceFolder,
  sourceCall,
  sourceFolderKey,
  type Feed,
  type SourceAccount,
  type SourceFolder,
  type SourceMessage,
  type SourceDetail,
} from "../mail-sources";

export interface MailSourceComposeRequest {
  account: SourceAccount;
  to?: string[];
  cc?: string[];
  subject?: string;
  html?: string;
  text?: string;
  inReplyTo?: string;
}

function avatarToneClass(seed: string): string {
  const normalized = (seed || "?").trim().toLowerCase();
  let hash = 2166136261;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `ws-mail-avatar-${(hash >>> 0) % 8}`;
}

function resolveRoleIcon(role: ExternalFolderRole): LucideIcon {
  switch (role) {
    case "inbox":
      return Inbox;
    case "drafts":
      return FileText;
    case "sent":
      return Send;
    case "archive":
      return Archive;
    case "junk":
      return AlertOctagon;
    case "trash":
      return Trash2;
    case "starred":
      return Pin;
    case "important":
      return Bookmark;
    case "category_personal":
    case "category_social":
    case "category_promotions":
    case "category_updates":
    case "category_forums":
    case "category_other":
      return Tag;
    default:
      return Folder;
  }
}

function resolveRoleIconColorClass(role: ExternalFolderRole): string {
  switch (role) {
    case "inbox":
      return "ws-mail-icon-inbox";
    case "starred":
      return "ws-mail-icon-pin";
    case "drafts":
      return "ws-mail-icon-drafts";
    case "sent":
      return "ws-mail-icon-sent";
    case "archive":
      return "ws-mail-icon-archive";
    case "junk":
      return "ws-mail-icon-junk";
    case "trash":
      return "ws-mail-icon-trash";
    default:
      return "";
  }
}

function FolderTooltip({
  enabled,
  label,
  children,
}: {
  enabled: boolean;
  label: string;
  children: ReactElement;
}) {
  if (!enabled) return children;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}

export function SourceAccountFolderList({
  account,
  activeFolder,
  isCollapsed,
  onSelectFolder,
  mailbox,
}: {
  account: SourceAccount;
  activeFolder: string;
  isCollapsed: boolean;
  onSelectFolder: (folder: string) => void;
  mailbox: string;
}) {
  const { t, i18n } = useTranslation();
  const [categoriesExpanded, setCategoriesExpanded] = useState(false);

  const foldersQuery = useQuery({
    queryKey: [
      ...workspaceKeys.appContributions(mailbox),
      "source-folders",
      account.source.plugin_id,
      account.source.id,
      account.id,
      account.email,
    ],
    queryFn: ({ signal }) =>
      sourceCall<{ folders: SourceFolder[] }>(
        account.source,
        "folders",
        { account_id: account.id },
        signal,
      ),
    retry: false,
  });

  if (foldersQuery.isPending) {
    return !isCollapsed ? (
      <div
        data-testid="source-folders-loading"
        className="mt-3 px-3 py-2 text-xs text-[var(--um-ink-secondary)]"
        role="status"
      >
        {t("state.loading")}
      </div>
    ) : null;
  }

  if (foldersQuery.isError) {
    return (
      <div
        data-testid="source-folders-error"
        className="mt-3 px-2 py-2 space-y-2 text-xs text-[var(--um-ink-secondary)]"
      >
        {!isCollapsed && <p role="alert">{t("error.SOURCE_UNAVAILABLE")}</p>}
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void foldersQuery.refetch()}
          className="h-7 px-2 text-xs"
        >
          {t("action.retry")}
        </Button>
      </div>
    );
  }

  const rawFolders = foldersQuery.data?.folders ?? [];
  const items: SourceFolder[] =
    rawFolders.length > 0 ? rawFolders : [{ id: "INBOX", name: "INBOX" }];
  const grouped = groupExternalFolders(items, t, i18n?.language);
  const categoryHeaderLabel = getExternalCategoryHeaderLabel(i18n?.language);

  const renderFolderButton = (entry: NormalizedExternalFolder) => {
    const { folder, role, label } = entry;
    const key = sourceFolderKey(account, folder.id);
    const isActive = activeFolder === key;
    const Icon = resolveRoleIcon(role);
    const iconColor = resolveRoleIconColorClass(role);
    const unread = folder.unseen ?? folder.unread ?? folder.unread_count ?? 0;
    const tooltipLabel = `${label}${unread > 0 ? ` (${unread})` : ""}`;
    return (
      <FolderTooltip key={folder.id} enabled={isCollapsed} label={tooltipLabel}>
        <Button
          data-testid={`source-folder-${folder.id}`}
          type="button"
          variant="ghost"
          onClick={() => onSelectFolder(key)}
          aria-current={isActive ? "page" : undefined}
          title={label}
          className={`${vellumNavItem} h-auto gap-2.5 font-normal ${
            isCollapsed ? "justify-center" : "justify-start"
          } ${isActive ? vellumNavItemActive : ""}`}
        >
          <Icon className={`w-4 h-4 shrink-0 ${iconColor}`} />
          {!isCollapsed && (
            <div className="flex-1 flex items-center justify-between overflow-hidden">
              <span className="truncate">{label}</span>
              {unread > 0 && (
                <span
                  data-testid="folder-unread-badge"
                  className="text-[11.5px] font-normal text-[var(--um-ink-muted)] tabular-nums leading-none"
                >
                  {unread}
                </span>
              )}
            </div>
          )}
        </Button>
      </FolderTooltip>
    );
  };

  return (
    <nav
      data-testid="source-account-folder-list"
      aria-label={account.email || account.displayName}
      className="mt-3 w-full"
    >
      {grouped.system.length > 0 && (
        <div data-testid="source-folders-system" className="space-y-0.5 w-full">
          {grouped.system.map(renderFolderButton)}
        </div>
      )}

      {grouped.custom.length > 0 && (
        <div
          data-testid="source-folders-custom"
          className="mt-3 pt-3 border-t border-[var(--um-border)] space-y-1 w-full"
        >
          {!isCollapsed && (
            <div className="px-2 pb-1 text-xs font-medium text-[var(--um-ink-secondary)]">
              {t("page.webmail.folders")}
            </div>
          )}
          <div className="space-y-0.5 w-full">
            {grouped.custom.map(renderFolderButton)}
          </div>
        </div>
      )}

      {grouped.categories.length > 0 && (
        <div
          data-testid="source-folders-categories"
          className="mt-3 pt-3 border-t border-[var(--um-border)] space-y-1 w-full"
        >
          <FolderTooltip enabled={isCollapsed} label={categoryHeaderLabel}>
            <Button
              type="button"
              variant="ghost"
              data-testid="source-categories-toggle"
              aria-expanded={categoriesExpanded}
              onClick={() => setCategoriesExpanded((prev) => !prev)}
              className="w-full h-auto justify-start flex items-center gap-2 px-2 py-1 rounded-lg text-xs font-medium text-[var(--um-ink-secondary)] hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)]"
            >
              {categoriesExpanded ? (
                <ChevronDown className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5 shrink-0" />
              )}
              {!isCollapsed && (
                <span className="truncate">{categoryHeaderLabel}</span>
              )}
            </Button>
          </FolderTooltip>
          {categoriesExpanded && (
            <div className="space-y-0.5 w-full">
              {grouped.categories.map(renderFolderButton)}
            </div>
          )}
        </div>
      )}
    </nav>
  );
}

function mailKey(message: SourceMessage) {
  return JSON.stringify([
    message.account?.source.plugin_id,
    message.account?.source.id,
    message.account?.id,
    message.folder,
    message.id,
  ]);
}

function cleanSenderName(from: MailboxAddress[]): string {
  const first = from[0];
  if (!first) return "";
  const rawName = (first.name || "").trim();
  if (rawName) {
    const cleaned = rawName
      .replace(/<[^>]*>/g, "")
      .replace(/^["']+|["']+$/g, "")
      .trim();
    if (cleaned) return cleaned;
  }
  return (first.email || "").replace(/^<|>$/g, "").trim();
}

function formatAddressList(
  value: MailboxAddress[] | string | undefined,
): string {
  if (!value) return "";
  if (typeof value === "string") return value;
  return value
    .map((addr) => {
      const name = (addr.name || "").trim();
      const email = (addr.email || "").trim();
      if (name && email && name !== email) return `${name} <${email}>`;
      return email || name;
    })
    .filter(Boolean)
    .join(", ");
}

function primaryRecipientSummary(
  value: MailboxAddress[] | string | undefined,
  fallback: string,
): string {
  if (!value) return fallback;
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed || fallback;
  }
  if (value.length === 0) return fallback;
  const first = value[0]?.name || value[0]?.email || "";
  if (!first) return fallback;
  return value.length > 1 ? `${first} +${value.length - 1}` : first;
}

function quotePlainText(text: string): string {
  if (!text) return "";
  return text
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
}

export function MailSourceView({
  accounts,
  activeFolder,
  mailbox,
  q,
  density = "comfortable",
  layout = "split",
  listWidth = 336,
  onOpenFolders,
  onComposeExternal,
  onRefreshingChange,
  topBarSlot,
}: {
  accounts: SourceAccount[];
  activeFolder: string;
  mailbox: string;
  q: string;
  density?: DensityMode;
  layout?: "split" | "list";
  listWidth?: number;
  onOpenFolders: () => void;
  onComposeExternal?: (request: MailSourceComposeRequest) => void;
  onRefreshingChange?: (refreshing: boolean) => void;
  topBarSlot?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState<SourceMessage | null>(null);
  const [headerDetailsOpen, setHeaderDetailsOpen] = useState(false);
  const activeSource = parseSourceFolder(activeFolder, accounts);
  const feeds: Feed[] = activeSource
    ? [
        {
          account: activeSource.account,
          folder: activeSource.folder,
          buffer: [],
        },
      ]
    : [];
  const accentClass = activeSource
    ? getAccountColorClass(activeSource.account, accounts)
    : "";

  // Resolve localized active folder label using cached folder metadata if available
  const cachedFolders = activeSource
    ? queryClient.getQueryData<{ folders: SourceFolder[] }>([
        ...workspaceKeys.appContributions(mailbox),
        "source-folders",
        activeSource.account.source.plugin_id,
        activeSource.account.source.id,
        activeSource.account.id,
        activeSource.account.email,
      ])?.folders
    : undefined;
  const matchedFolder = activeSource
    ? cachedFolders?.find((f) => f.id === activeSource.folder)
    : undefined;
  const activeFolderLabel = activeSource
    ? localizeExternalFolder(
        matchedFolder ?? { id: activeSource.folder, name: activeSource.folder },
        t,
        i18n?.language,
      )
    : "";

  const page = useInfiniteQuery({
    queryKey: [
      ...workspaceKeys.appContributions(mailbox),
      "mail-source-list",
      activeFolder,
      q,
      feeds.map((f) =>
        f.account ? sourceFolderKey(f.account, f.folder) : "local",
      ),
    ],
    initialPageParam: feeds,
    queryFn: ({ pageParam, signal }) => mergeMailFeeds(pageParam, q, signal),
    getNextPageParam: (last) => last.next,
    retry: false,
    enabled: feeds.length > 0,
  });

  useEffect(() => {
    onRefreshingChange?.(page.isRefetching);
    return () => onRefreshingChange?.(false);
  }, [page.isRefetching, onRefreshingChange]);

  const selectedKey = selected ? mailKey(selected) : null;

  useEffect(() => {
    setHeaderDetailsOpen(false);
  }, [selectedKey]);

  const detail = useQuery({
    queryKey: [
      ...workspaceKeys.appContributions(mailbox),
      "mail-source-detail",
      selectedKey,
    ],
    enabled: Boolean(selected?.account),
    retry: false,
    queryFn: ({ signal }) =>
      sourceCall<{ message: SourceDetail }>(
        selected!.account!.source,
        "read",
        { account_id: selected!.account!.id, message_id: selected!.id },
        signal,
      ),
  });

  const operation = useMutation({
    mutationFn: async ({
      message,
      action,
    }: {
      message: SourceMessage;
      action: "mark_read" | "mark_starred" | "delete";
    }) => {
      if (!message.account) return;
      await sourceCall(message.account.source, action, {
        account_id: message.account.id,
        ids: [message.id],
        read: !message.read,
        starred: !message.starred,
      });
      if (selected && mailKey(selected) === mailKey(message)) {
        if (action === "delete") {
          setSelected(null);
        } else {
          setSelected({
            ...selected,
            ...(action === "mark_read"
              ? { read: !selected.read }
              : { starred: !selected.starred }),
          });
        }
      }
      await page.refetch();
    },
  });

  const attachment = useMutation({
    mutationFn: async (part: { part_id: string; filename: string }) => {
      if (!selected?.account) return;
      const data = await sourceCall<{ content_b64: string }>(
        selected.account.source,
        "attachment",
        {
          account_id: selected.account.id,
          message_id: selected.id,
          part_id: part.part_id,
        },
      );
      const bytes = Uint8Array.from(atob(data.content_b64), (char) =>
        char.charCodeAt(0),
      );
      const url = URL.createObjectURL(
        new Blob([bytes], { type: "application/octet-stream" }),
      );
      const a = document.createElement("a");
      a.href = url;
      a.download = part.filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
  });

  const m = detail.isError ? undefined : detail.data?.message;
  const messages = page.isError
    ? []
    : (page.data?.pages.flatMap((p) => p.messages) ?? []);

  const handleReply = () => {
    if (!selected?.account || !onComposeExternal) return;
    const replyToAddr =
      m?.reply_to?.[0]?.email ||
      m?.from?.[0]?.email ||
      selected.from[0]?.email ||
      "";
    const subjectBase = m?.subject || selected.subject || "";
    const subject = /^re:/i.test(subjectBase)
      ? subjectBase
      : `Re: ${subjectBase}`;
    const quotedText = m?.text_body ? `\n\n${quotePlainText(m.text_body)}` : "";
    onComposeExternal({
      account: selected.account,
      to: replyToAddr ? [replyToAddr] : [],
      subject,
      text: quotedText,
      inReplyTo: m?.message_id,
    });
  };

  const handleForward = () => {
    if (!selected?.account || !onComposeExternal) return;
    const subjectBase = m?.subject || selected.subject || "";
    const subject = /^fwd:/i.test(subjectBase)
      ? subjectBase
      : `Fwd: ${subjectBase}`;
    onComposeExternal({
      account: selected.account,
      to: [],
      subject,
      text: m?.text_body ? `\n\n${m.text_body}` : "",
      html: m?.html_body
        ? `<br/><br/><blockquote>${sanitizeHtmlMail(m.html_body)}</blockquote>`
        : "",
    });
  };

  const isSplit = layout === "split";
  const rowPaddingClass =
    density === "list_only"
      ? "px-2.5 py-1.5"
      : density === "compact"
        ? "px-3 py-2"
        : "px-3 py-3";

  const showListPane = isSplit ? true : !selected;
  const showReadingPane = isSplit ? true : Boolean(selected);

  const selectedSenderName = selected
    ? cleanSenderName(m?.from ?? selected.from) ||
      activeSource?.account.email ||
      "?"
    : "";
  const selectedSenderEmail =
    (m?.from ?? selected?.from)?.[0]?.email?.trim() || "";
  const selectedAvatarTone = avatarToneClass(
    selectedSenderEmail || selectedSenderName,
  );
  const recipientDisplay = formatAddressList(m?.to ?? selected?.to);
  const recipientShort = primaryRecipientSummary(
    m?.to ?? selected?.to,
    t("webmail_next.to_me"),
  );
  const senderDisplayFull = formatAddressList(m?.from ?? selected?.from);
  const replyToDisplay = formatAddressList(m?.reply_to);

  return (
    <section
      data-testid="mail-source-view"
      data-layout={layout}
      data-density={density}
      className="flex min-w-0 min-h-0 flex-1 h-full overflow-hidden bg-[var(--um-surface)] text-[var(--um-ink)]"
    >
      {/* Pane 2: Message List */}
      <div
        data-testid="mail-source-list-pane"
        style={isSplit ? { width: `${listWidth}px` } : undefined}
        className={`h-full min-w-0 min-h-0 flex-col border-r border-[var(--um-border)] bg-[var(--ws-mail-list-bg,var(--um-surface))] ${
          !showListPane
            ? "hidden"
            : selected && isSplit
              ? "hidden md:flex md:shrink-0"
              : isSplit
                ? "flex flex-1 md:flex-none md:shrink-0"
                : "flex flex-1"
        }`}
      >
        {topBarSlot}
        <header className="min-h-[52px] px-4 py-3 border-b border-[var(--um-border)] flex items-center gap-2 shrink-0">
          <Button
            size="sm"
            variant="outline"
            className="lg:hidden h-7 px-2 text-xs"
            onClick={onOpenFolders}
          >
            {t("page.webmail.folders")}
          </Button>
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            {activeSource && (
              <span
                aria-hidden="true"
                data-testid="mail-source-accent-bar"
                className={`h-4 w-[3px] shrink-0 rounded-full ${accentClass}`}
              />
            )}
            <div className="min-w-0">
              <h2 className="truncate text-[15px] font-semibold leading-tight tracking-[-0.02em] text-[var(--um-ink-emphasis)]">
                {activeFolderLabel || activeSource?.account.email}
              </h2>
              {activeSource && (
                <p className="truncate text-[11px] text-[var(--um-ink-muted)]">
                  {activeSource.account.email}
                </p>
              )}
            </div>
          </div>
        </header>

        {(page.isError || !feeds.length) && (
          <div
            role="alert"
            className="px-3 py-2 text-xs text-[var(--um-danger-strong)] bg-[var(--um-danger-fill)] border-b border-[var(--um-danger-border)]"
          >
            {t("error.SOURCE_UNAVAILABLE")}
          </div>
        )}

        <div className="flex-1 min-h-0 overflow-y-auto px-2 py-1.5">
          {page.isPending && messages.length === 0 ? (
            <div
              role="status"
              className="px-4 py-8 text-center text-xs text-[var(--um-ink-secondary)]"
            >
              {t("state.loading")}
            </div>
          ) : !page.isError && messages.length === 0 ? (
            <WebmailEmptyState
              icon={Inbox}
              title={t("workspace.mail_sources.empty")}
              description={t("webmail_next.empty_folder_body")}
              testId="mail-source-empty"
            />
          ) : (
            <ul className="space-y-0.5">
              {messages.map((msg) => {
                const key = mailKey(msg);
                const isSelected = selectedKey === key;
                const senderName =
                  cleanSenderName(msg.from) ||
                  activeSource?.account.email ||
                  "?";
                const senderEmail = msg.from?.[0]?.email || "";
                const avatarTone = avatarToneClass(senderEmail || senderName);
                const rowAccent = msg.account
                  ? getAccountColorClass(msg.account, accounts)
                  : accentClass;
                const dateShort = formatListDate(msg.date, i18n?.language, {
                  yesterday: t("webmail_next.date_yesterday"),
                });
                const dateFull = formatFullDate(msg.date, i18n?.language);
                return (
                  <li key={key} className="relative">
                    {isSelected && (
                      <div className="absolute left-0 top-2 bottom-2 rounded-full w-[3px] bg-[var(--brand-primary)]" />
                    )}
                    <div
                      role="button"
                      tabIndex={0}
                      data-testid={`source-message-row-${msg.id}`}
                      aria-current={isSelected ? "true" : undefined}
                      onClick={() => {
                        operation.reset();
                        attachment.reset();
                        setSelected(msg);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          operation.reset();
                          attachment.reset();
                          setSelected(msg);
                        }
                      }}
                      className={`group flex items-start gap-2.5 rounded-xl cursor-pointer select-none transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--brand-primary)] focus-visible:-outline-offset-2 ${rowPaddingClass} ${
                        isSelected
                          ? "ws-mail-row-focus-selected"
                          : "hover:bg-[var(--ws-mail-row-hover,var(--um-row-hover))]"
                      }`}
                    >
                      {/* Vertical account accent bar + avatar (comfortable) or unread dot */}
                      {density === "comfortable" ? (
                        <div className="flex items-center gap-1.5 pt-0.5 shrink-0">
                          {rowAccent && (
                            <span
                              aria-hidden="true"
                              className={`h-7 w-[3px] rounded-full shrink-0 ${rowAccent}`}
                            />
                          )}
                          <div className="relative">
                            <div
                              aria-hidden="true"
                              className={`w-8 h-8 rounded-full text-xs font-semibold flex items-center justify-center ${avatarTone}`}
                            >
                              {avatarInitial(senderName, senderEmail)}
                            </div>
                            {!msg.read && (
                              <span
                                data-testid={`source-unread-dot-${msg.id}`}
                                className="absolute -top-0.5 -left-0.5 w-1.5 h-1.5 rounded-full bg-[var(--brand-primary)]"
                              />
                            )}
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-center gap-1.5 pt-1 shrink-0">
                          <span
                            className="w-1.5 h-1.5 flex items-center justify-center shrink-0"
                            aria-hidden={msg.read}
                          >
                            {!msg.read && (
                              <span
                                data-testid={`source-unread-dot-${msg.id}`}
                                className="w-1.5 h-1.5 rounded-full bg-[var(--brand-primary)]"
                              />
                            )}
                          </span>
                        </div>
                      )}

                      {/* Main text stack */}
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className={`truncate text-[13px] leading-5 ${
                              msg.read
                                ? "font-normal text-[var(--um-ink-secondary)]"
                                : "font-semibold text-[var(--um-ink-emphasis)]"
                            }`}
                          >
                            {senderName}
                          </span>
                          <div className="flex items-center gap-1.5 shrink-0">
                            {msg.has_attachments && (
                              <Paperclip
                                data-testid={`source-attachment-icon-${msg.id}`}
                                className="w-3.5 h-3.5 text-[var(--um-ink-muted)] shrink-0"
                              />
                            )}
                            <time
                              dateTime={msg.date || undefined}
                              title={dateFull}
                              className="text-[11px] text-[var(--um-ink-muted)] tabular-nums shrink-0"
                            >
                              {dateShort}
                            </time>
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-1.5">
                          <div
                            className={`truncate text-[13px] leading-5 ${
                              msg.read
                                ? "font-normal text-[var(--um-ink)]"
                                : "font-semibold text-[var(--um-ink-emphasis)]"
                            }`}
                          >
                            {msg.subject || t("page.webmail.no_subject")}
                          </div>
                          <button
                            type="button"
                            data-testid={`source-star-${msg.id}`}
                            aria-label={t(
                              msg.starred
                                ? "workspace.mail_sources.unstar"
                                : "webmail_next.star",
                            )}
                            onClick={(e) => {
                              e.stopPropagation();
                              operation.mutate({
                                message: msg,
                                action: "mark_starred",
                              });
                            }}
                            className={`p-0.5 rounded transition-opacity shrink-0 ${
                              msg.starred
                                ? "ws-mail-pin-active opacity-100"
                                : "text-[var(--um-ink-muted)] opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100 hover:text-[var(--um-ink)]"
                            }`}
                          >
                            <Pin
                              className={`w-3.5 h-3.5 ${
                                msg.starred ? "fill-current" : ""
                              }`}
                            />
                          </button>
                        </div>

                        {density !== "list_only" && msg.snippet && (
                          <p
                            className={`text-xs leading-[1.4] text-[var(--um-ink-muted)] mt-0.5 ${
                              density === "comfortable"
                                ? "line-clamp-2"
                                : "truncate"
                            }`}
                          >
                            {msg.snippet}
                          </p>
                        )}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}

          {page.hasNextPage && (
            <div className="p-3 flex justify-center">
              <Button
                variant="outline"
                size="sm"
                disabled={page.isFetchingNextPage}
                onClick={() => void page.fetchNextPage()}
              >
                {t("workspace.mail_sources.more")}
              </Button>
            </div>
          )}
        </div>
      </div>

      {/* Pane 3: Vellum Editorial Reading Pane */}
      <div
        data-testid="mail-source-reading-pane"
        className={`flex-1 min-w-0 h-full flex-col ws-mail-canvas overflow-hidden ${
          !showReadingPane
            ? "hidden"
            : !selected && isSplit
              ? "hidden md:flex"
              : "flex"
        }`}
      >
        {!selected ? (
          <WebmailEmptyState
            icon={MailOpen}
            title={t("webmail_next.empty_reading_title")}
            description={t("webmail_next.empty_reading_body")}
            testId="mail-source-reading-empty"
          />
        ) : (
          <>
            {/* Minimalist Floating Top Icon Toolbar */}
            <div className="h-12 px-3 sm:px-5 flex items-center justify-between gap-1.5 shrink-0">
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => setSelected(null)}
                  aria-label={t("action.back")}
                  title={t("action.back")}
                  className={`ws-mail-toolbar-btn ${isSplit ? "md:hidden" : ""}`}
                >
                  <ArrowLeft className="w-4 h-4" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={operation.isPending}
                  aria-pressed={selected.starred}
                  aria-label={t(
                    selected.starred
                      ? "workspace.mail_sources.unstar"
                      : "webmail_next.star",
                  )}
                  title={t(
                    selected.starred
                      ? "workspace.mail_sources.unstar"
                      : "webmail_next.star",
                  )}
                  onClick={() =>
                    operation.mutate({
                      message: selected,
                      action: "mark_starred",
                    })
                  }
                  className={`ws-mail-toolbar-btn ${
                    selected.starred ? "ws-mail-pin-active" : ""
                  }`}
                >
                  <Pin
                    className={`w-4 h-4 ${
                      selected.starred ? "fill-current" : ""
                    }`}
                  />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={operation.isPending}
                  aria-label={t(
                    selected.read
                      ? "webmail_next.mark_unread"
                      : "webmail_next.mark_read",
                  )}
                  title={t(
                    selected.read
                      ? "webmail_next.mark_unread"
                      : "webmail_next.mark_read",
                  )}
                  onClick={() =>
                    operation.mutate({ message: selected, action: "mark_read" })
                  }
                  className="ws-mail-toolbar-btn"
                >
                  {selected.read ? (
                    <Mail className="w-4 h-4" />
                  ) : (
                    <MailOpen className="w-4 h-4" />
                  )}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={operation.isPending}
                  aria-label={t("action.delete")}
                  title={t("action.delete")}
                  onClick={() =>
                    operation.mutate({ message: selected, action: "delete" })
                  }
                  className="ws-mail-toolbar-btn hover:text-[var(--um-danger-strong)]"
                >
                  <Trash2 className="w-4 h-4" />
                </Button>
              </div>
            </div>

            {(detail.isError || operation.isError || attachment.isError) && (
              <div
                role="alert"
                className="mx-3 sm:mx-7 mb-2 px-3.5 py-2 rounded-xl text-xs text-[var(--um-danger-strong)] bg-[var(--um-danger-fill)] border border-[var(--um-danger-border)]"
              >
                {t("error.SOURCE_UNAVAILABLE")}
              </div>
            )}

            {/* Scrollable Vellum Editorial Reading Surface */}
            <div className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-7 pt-1 pb-8">
              <div className="mx-auto w-full max-w-[820px] space-y-3">
                {/* Unified Editorial Subject Bar */}
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-1">
                  <h3 className="text-[19px] font-semibold leading-[1.32] tracking-[-0.02em] text-[var(--um-ink-emphasis)] break-words select-text min-w-0 flex-1">
                    {selected.subject || t("page.webmail.no_subject")}
                  </h3>
                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {activeFolderLabel && (
                      <span className="ws-mail-folder-pill">
                        {activeFolderLabel}
                      </span>
                    )}
                    {activeSource && (
                      <span className="ws-mail-folder-pill inline-flex items-center gap-1.5">
                        <span
                          aria-hidden="true"
                          className={`w-1.5 h-1.5 rounded-full ${accentClass}`}
                        />
                        <span className="truncate max-w-[160px]">
                          {activeSource.account.email}
                        </span>
                      </span>
                    )}
                  </div>
                </div>

                {/* Elevated White Message Card */}
                <article
                  data-testid="mail-source-message-card"
                  className="ws-mail-card rounded-xl"
                >
                  {/* Collapsible Minimalist Header */}
                  <div className="px-4 sm:px-6 pt-4 pb-3.5 rounded-t-xl flex items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-1 items-center gap-3">
                      <div
                        aria-hidden="true"
                        className={`w-9 h-9 rounded-full font-semibold text-sm flex items-center justify-center shrink-0 ${selectedAvatarTone}`}
                      >
                        {avatarInitial(selectedSenderName, selectedSenderEmail)}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[14px] font-semibold leading-5 text-[var(--um-ink-emphasis)]">
                          {selectedSenderName}
                        </div>
                        <button
                          type="button"
                          data-testid="source-header-details-toggle"
                          aria-expanded={headerDetailsOpen}
                          aria-label={
                            headerDetailsOpen
                              ? t("webmail_next.header_hide_details")
                              : t("webmail_next.header_show_details")
                          }
                          onClick={() => setHeaderDetailsOpen((prev) => !prev)}
                          className="mt-0.5 inline-flex items-center gap-1 max-w-full text-xs text-[var(--um-ink-secondary)] hover:text-[var(--um-ink)] rounded px-1 -ml-1 py-0.5 transition-colors"
                        >
                          <ChevronRight
                            className={`w-3 h-3 shrink-0 transition-transform duration-150 ${
                              headerDetailsOpen ? "rotate-90" : ""
                            }`}
                            aria-hidden="true"
                          />
                          <span className="truncate">
                            {t("webmail_next.header_to_prefix")}{" "}
                            {recipientShort}
                          </span>
                        </button>
                      </div>
                    </div>

                    <div className="shrink-0 flex items-center gap-1">
                      <time
                        dateTime={selected.date || undefined}
                        className="text-xs text-[var(--um-ink-muted)] tabular-nums mr-1 whitespace-nowrap"
                      >
                        {formatFullDate(selected.date, i18n?.language)}
                      </time>
                      {onComposeExternal && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          onClick={handleReply}
                          aria-label={t("page.webmail.compose_reply")}
                          title={t("page.webmail.compose_reply")}
                          className="ws-mail-toolbar-btn"
                        >
                          <Reply className="w-4 h-4" />
                        </Button>
                      )}
                    </div>
                  </div>

                  {/* Smooth Disclosure Header Details */}
                  <div
                    data-testid="source-header-details-panel"
                    data-open={headerDetailsOpen ? "true" : "false"}
                    className="ws-disclosure"
                  >
                    <div className="ws-disclosure-inner">
                      <div className="px-4 sm:px-6 py-3 border-t border-[var(--um-border-subtle)] bg-[var(--um-surface-subtle)]/60 text-xs space-y-1.5 select-text">
                        {senderDisplayFull && (
                          <div className="flex items-baseline gap-2">
                            <span className="text-[var(--um-ink-muted)] shrink-0">
                              {t("webmail_next.from_label", "From")}:
                            </span>
                            <span className="text-[var(--um-ink)] break-all">
                              {senderDisplayFull}
                            </span>
                          </div>
                        )}
                        {recipientDisplay && (
                          <div className="flex items-baseline gap-2">
                            <span className="text-[var(--um-ink-muted)] shrink-0">
                              {t("webmail_next.header_to_prefix")}
                            </span>
                            <span className="text-[var(--um-ink-secondary)] break-all">
                              {recipientDisplay}
                            </span>
                          </div>
                        )}
                        {replyToDisplay && (
                          <div className="flex items-baseline gap-2">
                            <span className="text-[var(--um-ink-muted)] shrink-0">
                              {t("webmail_next.header_reply_to")}
                            </span>
                            <span className="text-[var(--um-ink-secondary)] break-all">
                              {replyToDisplay}
                            </span>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Message Body + Attachments */}
                  <div className="px-4 sm:px-6 py-4 rounded-b-xl border-t border-[var(--um-border-subtle)]">
                    {detail.isPending ? (
                      <div
                        role="status"
                        className="py-6 text-xs text-[var(--um-ink-secondary)]"
                      >
                        {t("state.loading")}
                      </div>
                    ) : m?.html_body ? (
                      <div
                        data-testid="source-mail-body-bucket"
                        className="rounded-[var(--um-radius-md)] bg-white p-2 sm:p-3 max-w-full"
                      >
                        <iframe
                          data-testid="source-message-html-frame"
                          sandbox=""
                          referrerPolicy="no-referrer"
                          title={
                            selected.subject || t("page.webmail.no_subject")
                          }
                          className="w-full h-[min(70vh,720px)] min-h-[360px] border-0 bg-white rounded"
                          srcDoc={sanitizeHtmlMail(m.html_body)}
                        />
                      </div>
                    ) : m?.text_body ? (
                      <div
                        data-testid="source-message-text-body"
                        className="whitespace-pre-wrap text-[15px] leading-[1.78] text-[var(--um-ink)] select-text max-w-[68ch]"
                      >
                        {m.text_body}
                      </div>
                    ) : null}

                    {m?.attachments && m.attachments.length > 0 && (
                      <div className="mt-4 pt-3.5 border-t border-[var(--um-border-subtle)] flex flex-wrap gap-2">
                        {m.attachments.map((part) => (
                          <Button
                            key={part.part_id}
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={attachment.isPending}
                            onClick={() => attachment.mutate(part)}
                            className="h-auto rounded-xl border-[var(--um-border)] bg-[var(--um-surface-subtle)] px-3.5 py-2 text-[12.5px] font-normal gap-2 text-[var(--um-ink-secondary)] hover:bg-[var(--um-row-hover)]"
                          >
                            <Paperclip className="w-3 h-3 shrink-0" />
                            <span className="truncate max-w-[200px]">
                              {part.filename}
                            </span>
                          </Button>
                        ))}
                      </div>
                    )}

                    {/* Bottom Docked Reply / Forward Pills */}
                    {onComposeExternal && (
                      <div className="mt-6 pt-4 border-t border-[var(--um-border-subtle)] flex flex-wrap items-center justify-center gap-2.5">
                        <button
                          type="button"
                          data-testid="source-reply-button"
                          onClick={handleReply}
                          className="ws-mail-reply-pill ws-press"
                        >
                          <Reply className="w-3.5 h-3.5" />
                          <span>{t("webmail_next.reply")}</span>
                        </button>
                        <button
                          type="button"
                          data-testid="source-forward-button"
                          onClick={handleForward}
                          className="ws-mail-reply-pill ws-press"
                        >
                          <Forward className="w-3.5 h-3.5" />
                          <span>{t("webmail_next.forward")}</span>
                        </button>
                      </div>
                    )}
                  </div>
                </article>
              </div>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
