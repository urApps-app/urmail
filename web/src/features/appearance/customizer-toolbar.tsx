import { useTranslation } from "react-i18next";
import { ArrowLeft, RotateCcw, Save, Send, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import type { AppearanceScope } from "./types";

export interface DomainSummary {
  id: number;
  name?: string;
  fqdn?: string;
  display_fqdn?: string;
}

export function getDomainLabel(d: DomainSummary): string {
  return d.fqdn || d.display_fqdn || d.name || `#${d.id}`;
}

export function CustomizerToolbar({
  saving,
  publishing,
  loading,
  scope,
  canManagePlatform,
  domains,
  selectedDomainId,
  showUnpublishedBadge,
  onNavigateBack,
  onSaveDraft,
  onPublish,
  onSelectPlatformScope,
  onSelectDomainScope,
  onDomainChange,
  onDiscardDraft,
  onResetAllInheritance,
  persistDisabled = false,
  platformScopeUnavailable = false,
}: {
  saving: boolean;
  publishing: boolean;
  loading: boolean;
  scope: AppearanceScope;
  canManagePlatform: boolean;
  domains: DomainSummary[];
  selectedDomainId: number | null;
  showUnpublishedBadge: boolean;
  onNavigateBack: () => void;
  onSaveDraft: () => void;
  onPublish: () => void;
  onSelectPlatformScope: () => void;
  onSelectDomainScope: () => void;
  onDomainChange: (value: string) => void;
  onDiscardDraft: () => void;
  onResetAllInheritance: () => void;
  persistDisabled?: boolean;
  platformScopeUnavailable?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div
      data-testid="customizer-sticky-topbar"
      className="shrink-0 sticky top-0 z-10 border-b border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--card))] px-4 py-3 space-y-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onNavigateBack}
          className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors shrink-0 cursor-pointer"
        >
          <ArrowLeft className="h-3.5 w-3.5" />
          <span>
            {t("common.back", {
              defaultValue: "返回",
            })}
          </span>
        </button>

        <div className="flex items-center gap-1.5 shrink-0">
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 px-2.5 text-xs whitespace-nowrap"
            disabled={saving || publishing || loading || persistDisabled}
            onClick={() => void onSaveDraft()}
          >
            <Save className="mr-1 h-3 w-3" />
            {t("appearance.customizer.save_draft", {
              defaultValue: "Save Draft",
            })}
          </Button>
          <Button
            type="button"
            size="sm"
            className="h-7 px-2.5 text-xs whitespace-nowrap"
            disabled={saving || publishing || loading || persistDisabled}
            onClick={() => void onPublish()}
          >
            <Send className="mr-1 h-3 w-3" />
            {t("appearance.customizer.publish", {
              defaultValue: "Publish",
            })}
          </Button>
        </div>
      </div>

      {/* Scope Switcher */}
      <div className="space-y-2">
        <div className="grid grid-cols-2 gap-0.5 rounded-md border border-[var(--console-border,var(--border))] bg-[var(--console-canvas,var(--muted))] p-0.5">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={cn(
              "h-7 text-xs font-medium",
              scope === "platform"
                ? "bg-[var(--console-surface,var(--card))] text-foreground shadow-[var(--console-shadow-card,none)] hover:bg-[var(--console-surface,var(--card))]"
                : "text-muted-foreground hover:text-foreground hover:bg-transparent",
            )}
            disabled={!canManagePlatform}
            title={
              platformScopeUnavailable
                ? t("appearance.customizer.platform_scope_unavailable", {
                    defaultValue:
                      "Domain-scoped administrators cannot edit the platform default appearance",
                  })
                : undefined
            }
            onClick={onSelectPlatformScope}
          >
            {t("appearance.customizer.scope_platform", {
              defaultValue: "Platform Default",
            })}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={cn(
              "h-7 text-xs font-medium",
              scope === "domain"
                ? "bg-[var(--console-surface,var(--card))] text-foreground shadow-[var(--console-shadow-card,none)] hover:bg-[var(--console-surface,var(--card))]"
                : "text-muted-foreground hover:text-foreground hover:bg-transparent",
            )}
            disabled={domains.length === 0}
            onClick={onSelectDomainScope}
          >
            {t("appearance.customizer.scope_domain", {
              defaultValue: "Domain Override",
            })}
          </Button>
        </div>
        {scope === "domain" ? (
          <Select
            value={selectedDomainId ? String(selectedDomainId) : ""}
            onValueChange={onDomainChange}
          >
            <SelectTrigger
              className="h-8 text-xs bg-[var(--console-surface-subtle,var(--background))] border-[var(--console-border,var(--border))]"
              aria-label={t("appearance.customizer.select_domain", {
                defaultValue: "Select domain",
              })}
            >
              <SelectValue
                placeholder={t("appearance.customizer.select_domain", {
                  defaultValue: "Select domain",
                })}
              />
            </SelectTrigger>
            <SelectContent>
              {domains.map((d) => (
                <SelectItem key={d.id} value={String(d.id)}>
                  {getDomainLabel(d)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <div
            data-testid="appearance-domain-select-na"
            className="space-y-1"
          >
            <div
              aria-disabled="true"
              aria-label={t("appearance.customizer.select_domain", {
                defaultValue: "Select domain",
              })}
              className="flex h-8 w-full items-center justify-between rounded-md border border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--background))] px-3 text-xs text-muted-foreground opacity-70"
            >
              <span className="truncate">
                {selectedDomainId
                  ? getDomainLabel(
                      domains.find((d) => d.id === selectedDomainId) ?? {
                        id: selectedDomainId,
                      },
                    )
                  : t("appearance.customizer.domain_control_na_placeholder", {
                      defaultValue: "Not applicable for platform scope",
                    })}
              </span>
            </div>
            <p className="text-xs text-muted-foreground">
              {t("appearance.customizer.domain_control_na", {
                defaultValue:
                  "Domain selection does not apply while editing the platform default appearance",
              })}
            </p>
          </div>
        )}
        {platformScopeUnavailable && (
          <p className="text-xs text-muted-foreground">
            {t("appearance.customizer.platform_scope_unavailable", {
              defaultValue:
                "Domain-scoped administrators cannot edit the platform default appearance",
            })}
          </p>
        )}
      </div>

      {/* Status & Secondary Actions Sub-line */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        {showUnpublishedBadge ? (
          <Badge
            variant="warning"
            className="text-xs shrink-0 gap-1.5 font-medium"
          >
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 rounded-full bg-[var(--console-status-warn)]"
            />
            {t("appearance.customizer.unpublished_changes", {
              defaultValue: "Unpublished changes",
            })}
          </Badge>
        ) : (
          <Badge
            variant="secondary"
            className="text-xs shrink-0 gap-1.5 font-normal border border-[var(--console-border,var(--border))]"
          >
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 rounded-full bg-[var(--console-status-ok)]"
            />
            {t("appearance.customizer.up_to_date", {
              defaultValue: "Published",
            })}
          </Badge>
        )}

        {(showUnpublishedBadge || scope === "domain") && (
          <div className="flex items-center gap-1.5">
            {showUnpublishedBadge && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-xs text-muted-foreground hover:text-foreground"
                disabled={saving || publishing || loading}
                onClick={() => void onDiscardDraft()}
              >
                <Trash2 className="mr-1 h-3 w-3" />
                {t("appearance.customizer.discard_draft", {
                  defaultValue: "Discard Draft",
                })}
              </Button>
            )}
            {scope === "domain" && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-xs text-muted-foreground hover:text-foreground"
                disabled={saving || publishing || loading || !selectedDomainId}
                onClick={() => void onResetAllInheritance()}
              >
                <RotateCcw className="mr-1 h-3 w-3" />
                {t("appearance.customizer.reset_all_inheritance", {
                  defaultValue: "Reset All Inheritance",
                })}
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
