import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import {
  ArrowLeft,
  Building2,
  Check,
  Clock,
  Copy,
  CopyCheck,
  Download,
  FolderPlus,
  MoreHorizontal,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
  Users,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import type { PeopleGroup } from "@/features/mailbox/mailbox-people-api";
import { useDismissable } from "@/hooks/use-dismissable";
import {
  vellumCard,
  vellumNavItem,
  vellumNavItemActive,
  wsBadgeWarning,
  wsBtnDanger,
  wsBtnPrimary,
  wsBtnPrimarySm,
  wsBtnQuiet,
  wsBtnSecondarySm,
  wsInputSm,
  wsPopoverContent,
} from "@/features/workspace/components/vellum";
import type { ContactsViewMode } from "./contact-utils";

interface ContactsSidebarProps {
  view: ContactsViewMode;
  selectedGroupId: number | null;
  allCount: number;
  allCountHasMore?: boolean;
  recentCount: number;
  duplicateCount: number;
  corpEnabled: boolean;
  groups: PeopleGroup[];
  busy: boolean;
  onBackToMail: () => void;
  onNewContact: () => void;
  onSelectView: (view: ContactsViewMode, groupId?: number | null) => void;
  onCreateGroup: (name: string) => Promise<void>;
  onRenameGroup: (id: number, name: string) => Promise<void>;
  onDeleteGroup: (id: number) => Promise<void>;
  onExportGroupVcf?: (group: PeopleGroup) => void;
  onExportVcf: () => void;
  onExportCsv: () => void;
  onOpenImport: () => void;
  mobileOpen?: boolean;
  onCloseMobile?: () => void;
  hideBackToMail?: boolean;
  embedded?: boolean;
}

export function ContactsSidebar({
  view,
  selectedGroupId,
  allCount,
  allCountHasMore = false,
  recentCount,
  duplicateCount,
  corpEnabled,
  groups,
  busy,
  onBackToMail,
  onNewContact,
  onSelectView,
  onCreateGroup,
  onRenameGroup,
  onDeleteGroup,
  onExportGroupVcf,
  onExportVcf,
  onExportCsv,
  onOpenImport,
  mobileOpen = false,
  onCloseMobile,
  hideBackToMail = false,
  embedded = false,
}: ContactsSidebarProps) {
  const { t } = useTranslation();
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [newGroupName, setNewGroupName] = useState("");
  const [moreOpen, setMoreOpen] = useState(false);
  const [renamingGroupId, setRenamingGroupId] = useState<number | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [confirmDeleteGroupId, setConfirmDeleteGroupId] = useState<
    number | null
  >(null);
  const [copiedCarddav, setCopiedCarddav] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  const moreButtonRef = useRef<HTMLButtonElement>(null);

  // F10: outside click / Escape closes the More menu and returns focus.
  useDismissable(moreOpen, moreRef, () => setMoreOpen(false), moreButtonRef);

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newGroupName.trim();
    if (!trimmed || busy) return;
    await onCreateGroup(trimmed);
    setNewGroupName("");
    setCreatingGroup(false);
  };

  const handleRenameSubmit = async (e: React.FormEvent, id: number) => {
    e.preventDefault();
    const trimmed = renameValue.trim();
    if (!trimmed || busy) return;
    await onRenameGroup(id, trimmed);
    setRenamingGroupId(null);
    setRenameValue("");
  };

  const navItemClass = (active: boolean) =>
    `${vellumNavItem} ws-press text-left ${active ? `${vellumNavItemActive} hover:bg-[var(--um-nav-active)]` : ""}`;

  return (
    <aside
      data-testid="contacts-sidebar"
      className={`${
        mobileOpen
          ? "fixed inset-y-0 left-0 z-50 flex shadow-[var(--ws-elev-drawer)]"
          : "hidden lg:static lg:flex"
      } w-[228px] shrink-0 flex-col overflow-y-auto border-r border-[var(--um-border)] bg-[var(--um-sidebar)]`}
    >
      <div className="p-3 space-y-2 border-b border-[var(--um-border)]">
        {(!hideBackToMail || (mobileOpen && onCloseMobile)) && (
          <div className="flex items-center justify-between gap-1">
            {!hideBackToMail && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                data-testid="btn-contacts-back-to-mail"
                onClick={onBackToMail}
                className="h-auto px-2 py-1 text-xs font-medium text-[var(--um-ink-secondary)] hover:text-[var(--um-ink)] hover:bg-[var(--um-row-hover)] gap-1.5"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>{t("people.back_to_mail")}</span>
              </Button>
            )}
            {mobileOpen && onCloseMobile && (
              <Button
                type="button"
                size="icon"
                variant="ghost"
                onClick={onCloseMobile}
                aria-label={t("action.close")}
                className="lg:hidden h-6 w-6 p-1 text-[var(--um-ink-secondary)] hover:bg-[var(--um-row-hover)] ml-auto"
              >
                <X className="w-4 h-4" />
              </Button>
            )}
          </div>
        )}

        <Button
          type="button"
          size="sm"
          data-testid="btn-new-contact"
          onClick={() => {
            onNewContact();
            onCloseMobile?.();
          }}
          className={`${wsBtnPrimary} w-full`}
        >
          <Plus className="w-3.5 h-3.5" />
          <span>{t("webmail_next.contacts_add")}</span>
        </Button>
      </div>

      {/* Views */}
      <nav className="p-2 space-y-0.5" aria-label={t("contacts.title")}>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid="sidebar-view-all"
          onClick={() => {
            onSelectView("all", null);
            onCloseMobile?.();
          }}
          className={`h-auto font-normal ${navItemClass(view === "all")}`}
        >
          <span className="flex items-center gap-2 min-w-0">
            <Users className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">{t("people.all_contacts")}</span>
          </span>
          <span
            data-testid="sidebar-all-count"
            className="text-[11px] tabular-nums text-[var(--um-ink-muted)]"
          >
            {allCount}
            {allCountHasMore ? "+" : ""}
          </span>
        </Button>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid="sidebar-view-recent"
          onClick={() => {
            onSelectView("recent", null);
            onCloseMobile?.();
          }}
          className={`h-auto font-normal ${navItemClass(view === "recent")}`}
        >
          <span className="flex items-center gap-2 min-w-0">
            <Clock className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">
              {t("webmail_next.contacts_recent")}
            </span>
          </span>
          <span className="text-[11px] tabular-nums text-[var(--um-ink-muted)]">
            {recentCount}
          </span>
        </Button>

        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid="sidebar-view-duplicates"
          onClick={() => {
            onSelectView("duplicates", null);
            onCloseMobile?.();
          }}
          className={`h-auto font-normal ${navItemClass(view === "duplicates")}`}
        >
          <span className="flex items-center gap-2 min-w-0">
            <CopyCheck className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">
              {t("webmail_next.contacts_duplicates")}
            </span>
          </span>
          {duplicateCount > 0 && (
            <span
              data-testid="duplicates-count-badge"
              className={wsBadgeWarning}
            >
              {duplicateCount}
            </span>
          )}
        </Button>

        {corpEnabled && !embedded && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-testid="sidebar-view-corporate"
            onClick={() => {
              onSelectView("corporate", null);
              onCloseMobile?.();
            }}
            className={`h-auto font-normal ${navItemClass(view === "corporate")}`}
          >
            <span className="flex items-center gap-2 min-w-0">
              <Building2 className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">
                {t("webmail_next.contacts_corporate")}
              </span>
            </span>
          </Button>
        )}
      </nav>

      {/* Groups */}
      <div className="px-2 py-2 border-t border-[var(--um-border)] space-y-1.5">
        <div className="px-1 flex items-center justify-between">
          <span className="text-[11px] font-medium tracking-[0.04em] text-[var(--um-ink-muted)]">
            {t("webmail_next.contacts_groups")}
          </span>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            data-testid="btn-toggle-create-group"
            onClick={() => setCreatingGroup((prev) => !prev)}
            title={t("people.create_group")}
            aria-label={t("people.create_group")}
            className="h-6 w-6 p-1 text-[var(--um-ink-secondary)] hover:text-[var(--um-ink)] hover:bg-[var(--um-row-hover)]"
          >
            <FolderPlus className="w-3.5 h-3.5" />
          </Button>
        </div>

        {creatingGroup && (
          <form
            onSubmit={handleCreateSubmit}
            data-testid="create-group-form"
            className="px-1 space-y-1.5"
          >
            <Input
              data-testid="input-new-group-name"
              type="text"
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
              placeholder={t("people.group_name")}
              autoFocus
              className={`${wsInputSm} w-full text-xs shadow-none`}
            />
            <div className="flex items-center justify-end gap-1">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setCreatingGroup(false);
                  setNewGroupName("");
                }}
                className={`${wsBtnQuiet} h-7 px-2 text-xs`}
              >
                {t("action.cancel")}
              </Button>
              <Button
                type="submit"
                size="sm"
                data-testid="btn-submit-create-group"
                disabled={busy || !newGroupName.trim()}
                className={`${wsBtnPrimarySm} h-7 px-2.5 text-xs`}
              >
                {t("action.create")}
              </Button>
            </div>
          </form>
        )}

        <div className="space-y-0.5">
          {groups.map((group) => {
            const isActive = view === "group" && selectedGroupId === group.id;
            const isRenaming = renamingGroupId === group.id;
            const isConfirmingDelete = confirmDeleteGroupId === group.id;

            if (isRenaming) {
              return (
                <form
                  key={group.id}
                  onSubmit={(e) => void handleRenameSubmit(e, group.id)}
                  className="px-1 py-1 flex items-center gap-1"
                >
                  <Input
                    data-testid={`input-rename-group-${group.id}`}
                    type="text"
                    value={renameValue}
                    onChange={(e) => setRenameValue(e.target.value)}
                    aria-label={t("webmail_next.contacts_group_rename")}
                    autoFocus
                    className="flex-1 min-w-0 h-7 px-2 text-xs border-[var(--um-border-strong)] bg-[var(--um-ground)] text-[var(--um-ink)] rounded-lg shadow-none"
                  />
                  <Button
                    type="submit"
                    size="icon"
                    variant="ghost"
                    data-testid={`btn-save-rename-group-${group.id}`}
                    aria-label={t("action.save")}
                    className="h-6 w-6 p-1 text-[var(--um-success-text)] hover:bg-[var(--um-success-fill)]"
                  >
                    <Check className="w-3.5 h-3.5" />
                  </Button>
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    onClick={() => setRenamingGroupId(null)}
                    aria-label={t("action.cancel")}
                    className="h-6 w-6 p-1 text-[var(--um-ink-secondary)] hover:bg-[var(--um-row-hover)]"
                  >
                    <X className="w-3.5 h-3.5" />
                  </Button>
                </form>
              );
            }

            if (isConfirmingDelete) {
              return (
                <div
                  key={group.id}
                  data-testid={`confirm-delete-group-${group.id}`}
                  className="mx-1 p-2 rounded-lg border border-[var(--um-danger-border)] bg-[var(--um-danger-fill-soft)] text-[11px] space-y-1.5"
                >
                  <div className="font-medium text-[var(--um-danger-text)] truncate">
                    {group.name}
                  </div>
                  <div className="flex items-center justify-end gap-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setConfirmDeleteGroupId(null)}
                      className="h-auto px-1.5 py-0.5 text-[11px] text-[var(--um-ink-secondary)] hover:bg-[var(--um-surface)]"
                    >
                      {t("action.cancel")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="destructive"
                      data-testid={`btn-confirm-delete-group-${group.id}`}
                      disabled={busy}
                      onClick={async () => {
                        await onDeleteGroup(group.id);
                        setConfirmDeleteGroupId(null);
                      }}
                      className={`${wsBtnDanger} h-6 px-2 text-[11px]`}
                    >
                      {t("action.delete")}
                    </Button>
                  </div>
                </div>
              );
            }

            return (
              <div
                key={group.id}
                className={`group flex items-center gap-1 rounded-lg pr-1 ${
                  isActive
                    ? "bg-[var(--um-nav-active)]"
                    : "hover:bg-[var(--um-row-hover)]"
                }`}
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  data-testid={`sidebar-group-${group.id}`}
                  onClick={() => {
                    onSelectView("group", group.id);
                    onCloseMobile?.();
                  }}
                  className={`h-auto flex-1 min-w-0 px-2.5 py-1.5 text-[13px] flex items-center justify-between gap-1 text-left hover:bg-transparent ${
                    isActive
                      ? "font-semibold text-[var(--um-ink)]"
                      : "font-normal text-[var(--um-ink-secondary)] group-hover:text-[var(--um-ink)]"
                  }`}
                >
                  <span className="truncate">{group.name}</span>
                  <span className="text-[11px] tabular-nums text-[var(--um-ink-muted)] shrink-0">
                    {group.count ?? 0}
                  </span>
                </Button>
                {onExportGroupVcf && (
                  <Button
                    type="button"
                    size="icon"
                    variant="ghost"
                    data-testid={`btn-export-group-${group.id}`}
                    onClick={() => onExportGroupVcf(group)}
                    title={t("webmail_next.contacts_export_group_vcf")}
                    aria-label={t("webmail_next.contacts_export_group_vcf")}
                    className="h-5 w-5 opacity-100 md:opacity-0 md:group-hover:opacity-100 focus:opacity-100 p-1 text-[var(--um-ink-secondary)] hover:text-[var(--um-ink)]"
                  >
                    <Download className="w-3 h-3" />
                  </Button>
                )}
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  data-testid={`btn-rename-group-${group.id}`}
                  onClick={() => {
                    setConfirmDeleteGroupId(null);
                    setRenamingGroupId(group.id);
                    setRenameValue(group.name);
                  }}
                  title={t("webmail_next.contacts_group_rename")}
                  aria-label={t("webmail_next.contacts_group_rename")}
                  className="h-5 w-5 opacity-100 md:opacity-0 md:group-hover:opacity-100 focus:opacity-100 p-1 text-[var(--um-ink-secondary)] hover:text-[var(--um-ink)]"
                >
                  <Pencil className="w-3 h-3" />
                </Button>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  data-testid={`btn-delete-group-${group.id}`}
                  onClick={() => {
                    setRenamingGroupId(null);
                    setConfirmDeleteGroupId(group.id);
                  }}
                  title={t("people.delete_group")}
                  aria-label={t("people.delete_group")}
                  className="h-5 w-5 opacity-100 md:opacity-0 md:group-hover:opacity-100 focus:opacity-100 p-1 text-[var(--um-ink-secondary)] hover:text-[var(--um-danger-strong)]"
                >
                  <Trash2 className="w-3 h-3" />
                </Button>
              </div>
            );
          })}
        </div>
      </div>

      {/* Import / export / trash live in More; CardDAV stays visible. */}
      <div className="mt-auto space-y-1 border-t border-[var(--um-border)] p-2">
        <div className="relative" ref={moreRef}>
          {/* Native trigger keeps a DOM ref for the dismiss/focus-return contract. */}
          <Button
            asChild
            variant="ghost"
            size="sm"
            className="h-auto w-full justify-start gap-2 px-2.5 py-1.5 text-xs font-normal text-[var(--um-ink-secondary)] hover:bg-[var(--um-row-hover)] hover:text-[var(--um-ink)]"
          >
            <button
              ref={moreButtonRef}
              type="button"
              data-testid="btn-contacts-more"
              aria-label={t("workspace.nav.more")}
              aria-expanded={moreOpen}
              aria-haspopup="menu"
              onClick={() => setMoreOpen((open) => !open)}
            >
              <MoreHorizontal className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{t("workspace.nav.more")}</span>
            </button>
          </Button>
          {moreOpen ? (
            <div
              role="menu"
              data-testid="contacts-more-menu"
              className={`ws-popover-in absolute bottom-full left-0 z-30 mb-1.5 w-full min-w-44 p-1 ${wsPopoverContent}`}
            >
              <button
                type="button"
                role="menuitem"
                data-testid="btn-contacts-import"
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[13px] hover:bg-[var(--um-row-hover)]"
                onClick={() => {
                  setMoreOpen(false);
                  onOpenImport();
                }}
              >
                <Upload className="h-3.5 w-3.5 shrink-0" />
                {t("webmail_next.contacts_import_btn")}
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="btn-contacts-export-vcf"
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[13px] hover:bg-[var(--um-row-hover)]"
                onClick={() => {
                  setMoreOpen(false);
                  onExportVcf();
                }}
              >
                <Download className="h-3.5 w-3.5 shrink-0" />
                {t("people.export_contacts")}
              </button>
              <button
                type="button"
                role="menuitem"
                data-testid="btn-contacts-export-csv"
                className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-[13px] hover:bg-[var(--um-row-hover)]"
                onClick={() => {
                  setMoreOpen(false);
                  onExportCsv();
                }}
              >
                <Download className="h-3.5 w-3.5 shrink-0" />
                {t("webmail_next.contacts_export_csv")}
              </button>
              <Link
                to="/workspace/trash?kind=contact"
                role="menuitem"
                data-testid="contacts-trash-link"
                className="flex items-center gap-2 rounded-md px-2.5 py-2 text-[13px] text-[var(--um-ink)] hover:bg-[var(--um-row-hover)]"
                onClick={() => setMoreOpen(false)}
              >
                <Trash2 className="h-3.5 w-3.5 shrink-0" />
                {t("workspace.trash.title")}
              </Link>
            </div>
          ) : null}
        </div>

        {/* CardDAV Sync URL Card */}
        <div
          data-testid="contacts-carddav-card"
          className={`${vellumCard} mt-2 space-y-2 p-3 text-xs`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex min-w-0 items-center gap-1.5 font-semibold text-[var(--um-ink)]">
              <RefreshCw className="h-3.5 w-3.5 shrink-0 text-[var(--um-ink-muted)]" />
              <span className="truncate">
                {t("webmail_next.contacts_carddav_title")}
              </span>
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="btn-copy-carddav-url"
              onClick={() => {
                const origin =
                  typeof window !== "undefined" ? window.location.origin : "";
                const url = `${origin}/api/v1/carddav/`;
                void navigator.clipboard?.writeText(url);
                setCopiedCarddav(true);
                window.setTimeout(() => setCopiedCarddav(false), 1800);
                toast.success(t("webmail_next.contacts_carddav_copied"));
              }}
              aria-label={t("webmail_next.calendar_copy_url")}
              title={t("webmail_next.calendar_copy_url")}
              className={`${wsBtnSecondarySm} h-6 shrink-0 gap-1 rounded-[var(--um-radius-sm)] px-2 text-[11px] shadow-none`}
            >
              {copiedCarddav ? (
                <>
                  <Check className="h-3 w-3 text-[var(--um-success-text)]" />
                  <span>{t("webmail_next.calendar_copied")}</span>
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" />
                  <span>{t("webmail_next.calendar_copy_url")}</span>
                </>
              )}
            </Button>
          </div>
          <div className="truncate rounded-[var(--um-radius-sm)] bg-[var(--um-surface-subtle)] px-2 py-1 font-mono text-[11px] text-[var(--um-ink-muted)] select-all">
            {typeof window !== "undefined"
              ? `${window.location.origin}/api/v1/carddav/`
              : "/api/v1/carddav/"}
          </div>
        </div>
      </div>
    </aside>
  );
}
