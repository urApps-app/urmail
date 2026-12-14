import { Settings as SettingsIcon, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { PluginIcon } from "@/features/workspace/components/plugin-icon";
import { cn } from "@/lib/utils";
import { vellumNavItem, vellumNavItemActive } from "../components/vellum";

export interface SettingsNavItem {
  id: string;
  label: string;
  icon: LucideIcon;
  pluginIcon?: string;
  pluginIconUrl?: string;
}

export interface SettingsNavGroup {
  key: string;
  label: string;
  items: SettingsNavItem[];
}

export function SettingsNav({
  activeTab,
  onSelect,
  accountGroup,
  mailGroup,
  pluginGroup,
  navGroups,
}: {
  activeTab: string;
  onSelect: (tabId: string) => void;
  accountGroup: SettingsNavItem[];
  mailGroup: SettingsNavItem[];
  pluginGroup: SettingsNavItem[];
  navGroups: SettingsNavGroup[];
}) {
  const { t } = useTranslation();
  return (
    <aside
      data-testid="workspace-settings-nav"
      className="w-full shrink-0 border-b border-[var(--um-border)] bg-[var(--um-sidebar)] px-4 py-2 md:w-[228px] md:overflow-y-auto md:border-b-0 md:border-r md:p-4"
    >
      <div className="mb-4 hidden items-center gap-2 px-2.5 md:flex">
        <SettingsIcon className="h-4 w-4 text-[var(--um-ink-muted)]" />
        <span className="text-sm font-semibold tracking-[-0.01em] text-[var(--um-ink-emphasis)]">
          {t("workspace.settings.title")}
        </span>
      </div>

      {/* Mobile compact single-row tab selector (< md) */}
      <div className="md:hidden">
        <Select value={activeTab} onValueChange={onSelect}>
          <SelectTrigger
            data-testid="workspace-settings-mobile-select"
            aria-label={t("workspace.settings.title")}
            className="h-9 w-full rounded-[var(--um-radius-md)] border-[var(--um-border-strong)] bg-[var(--um-surface)] text-[13px] font-medium text-[var(--um-ink)] focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectLabel>{t("workspace.settings.group_account")}</SelectLabel>
              {accountGroup.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectGroup>
            <SelectGroup>
              <SelectLabel>{t("workspace.settings.group_mail")}</SelectLabel>
              {mailGroup.map((item) => (
                <SelectItem key={item.id} value={item.id}>
                  {item.label}
                </SelectItem>
              ))}
            </SelectGroup>
            {pluginGroup.length > 0 && (
              <SelectGroup>
                <SelectLabel>
                  {t("workspace.settings.group_plugins")}
                </SelectLabel>
                {pluginGroup.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectGroup>
            )}
          </SelectContent>
        </Select>
      </div>

      <nav className="hidden space-y-5 md:block">
        {navGroups.map((group) => (
          <div key={group.key}>
            <div className="mb-1.5 px-2.5 text-[11.5px] font-medium tracking-[0.03em] text-[var(--um-ink-muted)]">
              {group.label}
            </div>
            <div className="space-y-0.5">
              {group.items.map((item) => {
                const Icon = item.icon;
                const isActive = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-testid={`workspace-settings-nav-${item.id}`}
                    aria-current={isActive ? "page" : undefined}
                    onClick={() => onSelect(item.id)}
                    className={cn(
                      vellumNavItem,
                      "ws-press justify-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]",
                      isActive && vellumNavItemActive,
                    )}
                  >
                    {group.key === "plugins" &&
                    (item.pluginIconUrl || item.pluginIcon) ? (
                      <PluginIcon
                        name={item.pluginIcon}
                        iconUrl={item.pluginIconUrl}
                        className="h-3.5 w-3.5 shrink-0"
                      />
                    ) : (
                      <Icon className="h-3.5 w-3.5 shrink-0" />
                    )}
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </nav>
    </aside>
  );
}
