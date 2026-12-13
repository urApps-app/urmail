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
      className="w-full shrink-0 border-b border-[var(--um-border)] bg-[var(--um-ground)] p-3 md:w-[220px] md:overflow-y-auto md:border-b-0 md:border-r md:p-4"
    >
      <div className="mb-2 flex items-center gap-2 px-1 md:mb-4 md:px-2.5">
        <SettingsIcon className="h-4 w-4 text-[var(--um-ink-muted)]" />
        <span className="text-sm font-semibold tracking-[-0.01em] text-[var(--um-ink)]">
          {t("workspace.settings.title")}
        </span>
      </div>

      {/* Mobile compact tab selector (< md) */}
      <div className="md:hidden">
        <Select value={activeTab} onValueChange={onSelect}>
          <SelectTrigger
            data-testid="workspace-settings-mobile-select"
            aria-label={t("workspace.settings.title")}
            className="h-9 w-full rounded-lg border-[var(--um-border-strong)] bg-[var(--um-surface)] text-xs font-medium text-[var(--um-ink)] focus:ring-[var(--brand-primary)]"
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

      <nav className="hidden md:block space-y-5">
        {navGroups.map((group) => (
          <div key={group.key}>
            <div className="mb-1.5 px-2.5 text-[11px] tracking-[0.04em] text-[var(--um-ink-muted)]">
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
                      "justify-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-primary)]",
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
