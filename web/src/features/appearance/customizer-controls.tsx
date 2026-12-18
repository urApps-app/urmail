import type { ChangeEvent } from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronDown,
  ChevronRight,
  Laptop,
  Moon,
  Sun,
  Upload,
} from "lucide-react";
import { InlineAlert } from "@/components/console";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import {
  DEFAULT_PRIMARY_COLOR_DARK,
  DEFAULT_PRIMARY_COLOR_LIGHT,
  LOGIN_BG_GRADIENT_PRESETS,
  LOGIN_BG_SOLID_PRESETS,
  type AppearanceScope,
  type ColorModeDefault,
  type DensityDefault,
  type FontStackPreset,
  type LoginBackground,
  type RadiusPreset,
  type SiteIdentity,
  type ThemeOptionsPayload,
  type ThemeStyleVariation,
} from "./types";

function InheritanceBadge({
  show,
  inherited,
  onReset,
  inheritedLabel,
  resetLabel,
}: {
  show: boolean;
  inherited: boolean;
  onReset: () => void;
  inheritedLabel: string;
  resetLabel: string;
}) {
  if (!show) return null;
  return inherited ? (
    <Badge variant="secondary" className="text-xs">
      {inheritedLabel}
    </Badge>
  ) : (
    <button
      type="button"
      onClick={onReset}
      className="text-xs underline text-muted-foreground hover:text-foreground cursor-pointer"
    >
      {resetLabel}
    </button>
  );
}

interface VisualOptionItem<T extends string> {
  value: T;
  label: string;
  preview?: React.ReactNode;
}

function VisualOptionGroup<T extends string>({
  ariaLabel,
  value,
  options,
  onChange,
  columns = 3,
}: {
  ariaLabel: string;
  value: T;
  options: Array<VisualOptionItem<T>>;
  onChange: (next: T) => void;
  columns?: 2 | 3 | 4;
}) {
  const gridCols =
    columns === 2
      ? "grid-cols-2"
      : columns === 4
        ? "grid-cols-4"
        : "grid-cols-3";
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={`grid ${gridCols} gap-1.5`}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(opt.value)}
            className={cn(
              "console-press min-h-11 md:min-h-0 flex flex-col items-center justify-center gap-1 rounded-md border px-2 py-2 text-xs font-medium transition-colors cursor-pointer",
              active
                ? "border-[var(--console-ink,var(--primary))] bg-[var(--console-surface-selected,var(--muted))] text-[var(--console-ink,var(--foreground))] shadow-[var(--console-shadow-card,none)]"
                : "border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--background))] text-muted-foreground hover:border-[var(--console-border-strong,var(--border))] hover:bg-[var(--console-surface-hover,var(--muted))] hover:text-foreground",
            )}
          >
            {opt.preview}
            <span className="truncate max-w-full">{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}

interface AccordionSectionProps {
  id: string;
  title: string;
  isOpen: boolean;
  onToggle: (id: string) => void;
  children: React.ReactNode;
}

function AccordionSection({
  id,
  title,
  isOpen,
  onToggle,
  children,
}: AccordionSectionProps) {
  return (
    <div className="rounded-lg border border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--card))] shadow-[var(--console-shadow-card,none)] overflow-hidden">
      <button
        type="button"
        onClick={() => onToggle(id)}
        aria-expanded={isOpen}
        className="flex min-h-11 md:min-h-0 w-full items-center justify-between px-3.5 py-2.5 text-left text-xs font-semibold tracking-tight text-foreground hover:bg-[var(--console-surface-hover,var(--muted))] transition-colors cursor-pointer"
      >
        <span>{title}</span>
        {isOpen ? (
          <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
        )}
      </button>
      {isOpen && (
        <div className="border-t border-[var(--console-border,var(--border))] bg-[var(--console-surface-subtle,var(--card))] px-3.5 py-3.5 space-y-3.5">
          {children}
        </div>
      )}
    </div>
  );
}

export function CustomizerControls({
  loadError,
  openSections,
  toggleSection,
  scope,
  isFieldInherited,
  handleResetInheritanceField,
  identityDraft,
  platformBaselineIdentity,
  updateIdentityField,
  effectiveIdentity,
  uploadingField,
  handleUploadAsset,
  styleVariations,
  effectiveOptions,
  isOptionInherited,
  handleResetOptionField,
  updateOptionsField,
  handleSelectStyleVariation,
  optionsDraft,
}: {
  loadError: string | null;
  openSections: Record<string, boolean>;
  toggleSection: (id: string) => void;
  scope: AppearanceScope;
  isFieldInherited: (key: keyof SiteIdentity) => boolean;
  handleResetInheritanceField: (keys: string[]) => void | Promise<void>;
  identityDraft: SiteIdentity;
  platformBaselineIdentity: SiteIdentity | null | undefined;
  updateIdentityField: <K extends keyof SiteIdentity>(
    key: K,
    value: SiteIdentity[K],
  ) => void;
  effectiveIdentity: SiteIdentity;
  uploadingField: string | null;
  handleUploadAsset: (
    event: ChangeEvent<HTMLInputElement>,
    target: "logo" | "favicon" | "login_bg",
  ) => void | Promise<void>;
  styleVariations: ThemeStyleVariation[];
  effectiveOptions: ThemeOptionsPayload;
  isOptionInherited: (key: keyof ThemeOptionsPayload) => boolean;
  handleResetOptionField: (key: keyof ThemeOptionsPayload) => void;
  updateOptionsField: <K extends keyof ThemeOptionsPayload>(
    key: K,
    value: ThemeOptionsPayload[K],
  ) => void;
  handleSelectStyleVariation: (variation: ThemeStyleVariation) => void;
  optionsDraft: ThemeOptionsPayload;
}) {
  const { t } = useTranslation();
  const inheritedLabel = t("appearance.customizer.inherited_from_platform", {
    defaultValue: "Inherited from platform",
  });
  const resetLabel = t("appearance.customizer.reset", {
    defaultValue: "Reset",
  });
  const loginBg: LoginBackground = effectiveOptions.login_background ?? {
    type: "solid",
    value: "var(--um-ground)",
  };
  return (
    <div className="shrink-0 lg:flex-1 lg:min-h-0 lg:overflow-y-auto p-3.5 space-y-3">
      {loadError && (
        <InlineAlert
          variant="destructive"
          message={loadError}
          className="px-3 py-2.5 text-xs"
        />
      )}

      {/* Accordion Sections */}
      <div className="space-y-2.5">
        {/* 1. Site Identity */}
        <AccordionSection
          id="identity"
          title={t("appearance.customizer.section.identity", {
            defaultValue: "Site Identity",
          })}
          isOpen={openSections.identity}
          onToggle={toggleSection}
        >
          {/* site_name */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="appearance-site-name"
                className="text-xs font-medium"
              >
                {t("appearance.customizer.site_name", {
                  defaultValue: "Site Name",
                })}
              </label>
              {scope === "domain" &&
                (isFieldInherited("site_name") ? (
                  <Badge variant="secondary" className="text-xs">
                    {t("appearance.customizer.inherited_from_platform", {
                      defaultValue: "Inherited from platform",
                    })}
                  </Badge>
                ) : (
                  <button
                    type="button"
                    onClick={() =>
                      void handleResetInheritanceField(["site_name"])
                    }
                    className="text-xs underline text-muted-foreground hover:text-foreground cursor-pointer"
                  >
                    {t("appearance.customizer.reset", {
                      defaultValue: "Reset",
                    })}
                  </button>
                ))}
            </div>
            <Input
              id="appearance-site-name"
              value={identityDraft.site_name ?? ""}
              placeholder={
                scope === "domain"
                  ? platformBaselineIdentity?.site_name || "urMail"
                  : "urMail"
              }
              onChange={(e) => updateIdentityField("site_name", e.target.value)}
            />
          </div>

          {/* primary_color_light */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="appearance-primary-light"
                className="text-xs font-medium"
              >
                {t("appearance.customizer.primary_color_light", {
                  defaultValue: "Primary Color (Light)",
                })}
              </label>
              {scope === "domain" &&
                (isFieldInherited("primary_color_light") ? (
                  <Badge variant="secondary" className="text-xs">
                    {t("appearance.customizer.inherited_from_platform", {
                      defaultValue: "Inherited from platform",
                    })}
                  </Badge>
                ) : (
                  <button
                    type="button"
                    onClick={() =>
                      void handleResetInheritanceField(["primary_color_light"])
                    }
                    className="text-xs underline text-muted-foreground hover:text-foreground cursor-pointer"
                  >
                    {t("appearance.customizer.reset", {
                      defaultValue: "Reset",
                    })}
                  </button>
                ))}
            </div>
            <div className="flex items-center gap-2">
              <input
                type="color"
                aria-label={t(
                  "appearance.customizer.primary_color_light_picker",
                  {
                    defaultValue: "Pick light primary color",
                  },
                )}
                value={
                  identityDraft.primary_color_light ||
                  platformBaselineIdentity?.primary_color_light ||
                  DEFAULT_PRIMARY_COLOR_LIGHT
                }
                onChange={(e) =>
                  updateIdentityField("primary_color_light", e.target.value)
                }
                className="h-9 w-11 rounded border bg-background p-1 cursor-pointer"
              />
              <Input
                id="appearance-primary-light"
                value={identityDraft.primary_color_light ?? ""}
                placeholder={
                  platformBaselineIdentity?.primary_color_light ||
                  DEFAULT_PRIMARY_COLOR_LIGHT
                }
                onChange={(e) =>
                  updateIdentityField("primary_color_light", e.target.value)
                }
              />
              {Boolean(identityDraft.primary_color_light) && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-9 px-2 text-xs text-muted-foreground shrink-0"
                  onClick={() => updateIdentityField("primary_color_light", "")}
                >
                  {t("appearance.customizer.reset_to_theme_default", {
                    defaultValue: "Reset to theme default",
                  })}
                </Button>
              )}
            </div>
          </div>

          {/* primary_color_dark */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="appearance-primary-dark"
                className="text-xs font-medium"
              >
                {t("appearance.customizer.primary_color_dark", {
                  defaultValue: "Primary Color (Dark)",
                })}
              </label>
              {scope === "domain" &&
                (isFieldInherited("primary_color_dark") ? (
                  <Badge variant="secondary" className="text-xs">
                    {t("appearance.customizer.inherited_from_platform", {
                      defaultValue: "Inherited from platform",
                    })}
                  </Badge>
                ) : (
                  <button
                    type="button"
                    onClick={() =>
                      void handleResetInheritanceField(["primary_color_dark"])
                    }
                    className="text-xs underline text-muted-foreground hover:text-foreground cursor-pointer"
                  >
                    {t("appearance.customizer.reset", {
                      defaultValue: "Reset",
                    })}
                  </button>
                ))}
            </div>
            <div className="flex items-center gap-2">
              <input
                type="color"
                aria-label={t(
                  "appearance.customizer.primary_color_dark_picker",
                  {
                    defaultValue: "Pick dark primary color",
                  },
                )}
                value={
                  identityDraft.primary_color_dark ||
                  platformBaselineIdentity?.primary_color_dark ||
                  DEFAULT_PRIMARY_COLOR_DARK
                }
                onChange={(e) =>
                  updateIdentityField("primary_color_dark", e.target.value)
                }
                className="h-9 w-11 rounded border bg-background p-1 cursor-pointer"
              />
              <Input
                id="appearance-primary-dark"
                value={identityDraft.primary_color_dark ?? ""}
                placeholder={
                  platformBaselineIdentity?.primary_color_dark ||
                  DEFAULT_PRIMARY_COLOR_DARK
                }
                onChange={(e) =>
                  updateIdentityField("primary_color_dark", e.target.value)
                }
              />
              {Boolean(identityDraft.primary_color_dark) && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-9 px-2 text-xs text-muted-foreground shrink-0"
                  onClick={() => updateIdentityField("primary_color_dark", "")}
                >
                  {t("appearance.customizer.reset_to_theme_default", {
                    defaultValue: "Reset to theme default",
                  })}
                </Button>
              )}
            </div>
          </div>

          {/* Logo upload */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium">
                {t("appearance.customizer.logo", { defaultValue: "Logo" })}
              </span>
              {scope === "domain" &&
                (isFieldInherited("logo_url") ? (
                  <Badge variant="secondary" className="text-xs">
                    {t("appearance.customizer.inherited_from_platform", {
                      defaultValue: "Inherited from platform",
                    })}
                  </Badge>
                ) : (
                  <button
                    type="button"
                    onClick={() =>
                      void handleResetInheritanceField([
                        "logo_url",
                        "logo_asset_sha256",
                      ])
                    }
                    className="text-xs underline text-muted-foreground hover:text-foreground cursor-pointer"
                  >
                    {t("appearance.customizer.reset", {
                      defaultValue: "Reset",
                    })}
                  </button>
                ))}
            </div>
            <div className="flex items-center gap-2">
              {effectiveIdentity.logo_url && (
                <img
                  src={effectiveIdentity.logo_url}
                  alt="Logo preview"
                  className="h-8 w-8 rounded border object-contain p-0.5"
                />
              )}
              <label className="inline-flex min-h-11 md:min-h-0 items-center gap-1.5 rounded-md border border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--background))] px-3 py-1.5 text-xs font-medium hover:bg-[var(--console-surface-hover,var(--muted))] transition-colors cursor-pointer console-press">
                <Upload className="h-3.5 w-3.5" />
                <span>
                  {uploadingField === "logo"
                    ? t("appearance.customizer.uploading", {
                        defaultValue: "Uploading...",
                      })
                    : t("appearance.customizer.upload_logo", {
                        defaultValue: "Upload Logo",
                      })}
                </span>
                <input
                  type="file"
                  accept="image/*"
                  className="sr-only"
                  onChange={(e) => void handleUploadAsset(e, "logo")}
                />
              </label>
            </div>
          </div>

          {/* Favicon upload */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium">
                {t("appearance.customizer.favicon", {
                  defaultValue: "Favicon",
                })}
              </span>
              {scope === "domain" &&
                (isFieldInherited("favicon_url") ? (
                  <Badge variant="secondary" className="text-xs">
                    {t("appearance.customizer.inherited_from_platform", {
                      defaultValue: "Inherited from platform",
                    })}
                  </Badge>
                ) : (
                  <button
                    type="button"
                    onClick={() =>
                      void handleResetInheritanceField([
                        "favicon_url",
                        "favicon_asset_sha256",
                      ])
                    }
                    className="text-xs underline text-muted-foreground hover:text-foreground cursor-pointer"
                  >
                    {t("appearance.customizer.reset", {
                      defaultValue: "Reset",
                    })}
                  </button>
                ))}
            </div>
            <div className="flex items-center gap-2">
              {effectiveIdentity.favicon_url && (
                <img
                  src={effectiveIdentity.favicon_url}
                  alt="Favicon preview"
                  className="h-6 w-6 rounded border object-contain p-0.5"
                />
              )}
              <label className="inline-flex min-h-11 md:min-h-0 items-center gap-1.5 rounded-md border border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--background))] px-3 py-1.5 text-xs font-medium hover:bg-[var(--console-surface-hover,var(--muted))] transition-colors cursor-pointer console-press">
                <Upload className="h-3.5 w-3.5" />
                <span>
                  {uploadingField === "favicon"
                    ? t("appearance.customizer.uploading", {
                        defaultValue: "Uploading...",
                      })
                    : t("appearance.customizer.upload_favicon", {
                        defaultValue: "Upload Favicon",
                      })}
                </span>
                <input
                  type="file"
                  accept="image/*"
                  className="sr-only"
                  onChange={(e) => void handleUploadAsset(e, "favicon")}
                />
              </label>
            </div>
          </div>
        </AccordionSection>

        {/* 2. Theme & Color Mode */}
        <AccordionSection
          id="theme"
          title={t("appearance.customizer.section.theme", {
            defaultValue: "Theme & Color Mode",
          })}
          isOpen={openSections.theme}
          onToggle={toggleSection}
        >
          {styleVariations.length > 0 && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-medium">
                  {t("appearance.customizer.style_variation", {
                    defaultValue: "Style Variation",
                  })}
                </span>
                <InheritanceBadge
                  show={scope === "domain"}
                  inherited={isOptionInherited("style_variation")}
                  onReset={() => handleResetOptionField("style_variation")}
                  inheritedLabel={inheritedLabel}
                  resetLabel={resetLabel}
                />
              </div>
              <div
                className="grid grid-cols-3 gap-2"
                data-testid="style-variations-picker"
              >
                {styleVariations.map((variation) => {
                  const activeVarId =
                    effectiveOptions.style_variation || styleVariations[0]?.id;
                  const isActive = activeVarId === variation.id;
                  const swatches =
                    variation.swatches && variation.swatches.length > 0
                      ? variation.swatches.slice(0, 3)
                      : [
                          variation.tokens?.light?.["--um-ground"] ??
                            "var(--background)",
                          variation.tokens?.light?.["--um-surface"] ??
                            "var(--card)",
                          variation.tokens?.light?.["--brand-primary"] ??
                            "var(--primary)",
                        ];
                  return (
                    <button
                      key={variation.id}
                      type="button"
                      title={variation.name}
                      data-testid={`style-variation-${variation.id}`}
                      onClick={() => handleSelectStyleVariation(variation)}
                      className={cn(
                        "console-press min-h-11 md:min-h-0 flex flex-col items-start gap-1.5 rounded-md border p-2 text-left transition-colors cursor-pointer",
                        isActive
                          ? "border-[var(--console-ink,var(--primary))] bg-[var(--console-surface-selected,var(--muted))] text-[var(--console-ink,var(--foreground))] shadow-[var(--console-shadow-card,none)]"
                          : "border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--background))] hover:bg-[var(--console-surface-hover,var(--muted))] hover:border-[var(--console-border-strong,var(--border))]",
                      )}
                    >
                      <div className="flex items-center gap-1">
                        {swatches.map((color, idx) => (
                          <span
                            key={`${variation.id}-sw-${idx}`}
                            className="h-3.5 w-3.5 rounded-full border border-[var(--console-border-strong,var(--border))]"
                            style={{ backgroundColor: color }}
                          />
                        ))}
                      </div>
                      <span className="text-xs font-medium truncate w-full">
                        {variation.name}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-medium">
                {t("appearance.customizer.color_mode_default", {
                  defaultValue: "Default Color Mode",
                })}
              </label>
              <InheritanceBadge
                show={scope === "domain"}
                inherited={isOptionInherited("color_mode_default")}
                onReset={() => handleResetOptionField("color_mode_default")}
                inheritedLabel={inheritedLabel}
                resetLabel={resetLabel}
              />
            </div>
            <VisualOptionGroup
              ariaLabel={t("appearance.customizer.color_mode_default", {
                defaultValue: "Default Color Mode",
              })}
              value={effectiveOptions.color_mode_default ?? "light"}
              onChange={(val) =>
                updateOptionsField(
                  "color_mode_default",
                  val as ColorModeDefault,
                )
              }
              options={[
                {
                  value: "light",
                  label: t("appearance.customizer.color_mode_light", {
                    defaultValue: "Light",
                  }),
                  preview: <Sun className="h-3.5 w-3.5" />,
                },
                {
                  value: "dark",
                  label: t("appearance.customizer.color_mode_dark", {
                    defaultValue: "Dark",
                  }),
                  preview: <Moon className="h-3.5 w-3.5" />,
                },
                {
                  value: "system",
                  label: t("appearance.customizer.color_mode_system", {
                    defaultValue: "System",
                  }),
                  preview: <Laptop className="h-3.5 w-3.5" />,
                },
              ]}
            />
          </div>

          <div className="flex min-h-11 md:min-h-0 items-center justify-between rounded-md border border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--background))] p-2.5">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-xs font-medium">
                {t("appearance.customizer.color_mode_locked", {
                  defaultValue: "Lock Color Mode",
                })}
              </span>
              <InheritanceBadge
                show={scope === "domain"}
                inherited={isOptionInherited("color_mode_locked")}
                onReset={() => handleResetOptionField("color_mode_locked")}
                inheritedLabel={inheritedLabel}
                resetLabel={resetLabel}
              />
            </div>
            <Switch
              checked={Boolean(effectiveOptions.color_mode_locked)}
              onCheckedChange={(checked) =>
                updateOptionsField("color_mode_locked", checked)
              }
            />
          </div>
        </AccordionSection>

        {/* 3. Typography & Radius */}
        <AccordionSection
          id="typography"
          title={t("appearance.customizer.section.typography", {
            defaultValue: "Typography & Radius",
          })}
          isOpen={openSections.typography}
          onToggle={toggleSection}
        >
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-medium">
                {t("appearance.customizer.radius", {
                  defaultValue: "Corner Radius",
                })}
              </label>
              <InheritanceBadge
                show={scope === "domain"}
                inherited={isOptionInherited("radius")}
                onReset={() => handleResetOptionField("radius")}
                inheritedLabel={inheritedLabel}
                resetLabel={resetLabel}
              />
            </div>
            <VisualOptionGroup
              ariaLabel={t("appearance.customizer.radius", {
                defaultValue: "Corner Radius",
              })}
              value={effectiveOptions.radius ?? "standard"}
              onChange={(val) =>
                updateOptionsField("radius", val as RadiusPreset)
              }
              options={[
                {
                  value: "sharp",
                  label: t("appearance.customizer.opt_radius_sharp", {
                    defaultValue: "Sharp",
                  }),
                  preview: (
                    <span className="h-3.5 w-5 border border-current rounded-none" />
                  ),
                },
                {
                  value: "standard",
                  label: t("appearance.customizer.opt_radius_standard", {
                    defaultValue: "Standard",
                  }),
                  preview: (
                    <span className="h-3.5 w-5 border border-current rounded" />
                  ),
                },
                {
                  value: "rounded",
                  label: t("appearance.customizer.opt_radius_rounded", {
                    defaultValue: "Rounded",
                  }),
                  preview: (
                    <span className="h-3.5 w-5 border border-current rounded-full" />
                  ),
                },
              ]}
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-medium">
                {t("appearance.customizer.font_stack", {
                  defaultValue: "Font Stack",
                })}
              </label>
              <InheritanceBadge
                show={scope === "domain"}
                inherited={isOptionInherited("font_stack")}
                onReset={() => handleResetOptionField("font_stack")}
                inheritedLabel={inheritedLabel}
                resetLabel={resetLabel}
              />
            </div>
            <VisualOptionGroup
              columns={2}
              ariaLabel={t("appearance.customizer.font_stack", {
                defaultValue: "Font Stack",
              })}
              value={effectiveOptions.font_stack ?? "system"}
              onChange={(val) =>
                updateOptionsField("font_stack", val as FontStackPreset)
              }
              options={[
                {
                  value: "system",
                  label: t("appearance.customizer.opt_font_system", {
                    defaultValue: "System",
                  }),
                  preview: <span className="text-xs font-sans">Aa</span>,
                },
                {
                  value: "sans",
                  label: t("appearance.customizer.opt_font_sans", {
                    defaultValue: "Sans",
                  }),
                  preview: <span className="text-xs font-sans">Ag</span>,
                },
                {
                  value: "serif",
                  label: t("appearance.customizer.opt_font_serif", {
                    defaultValue: "Serif",
                  }),
                  preview: <span className="text-xs font-serif">Aa</span>,
                },
                {
                  value: "cjk",
                  label: t("appearance.customizer.opt_font_cjk", {
                    defaultValue: "CJK",
                  }),
                  preview: <span className="text-xs">汉</span>,
                },
              ]}
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-medium">
                {t("appearance.customizer.density_default", {
                  defaultValue: "Default Density",
                })}
              </label>
              <InheritanceBadge
                show={scope === "domain"}
                inherited={isOptionInherited("density_default")}
                onReset={() => handleResetOptionField("density_default")}
                inheritedLabel={inheritedLabel}
                resetLabel={resetLabel}
              />
            </div>
            <VisualOptionGroup
              ariaLabel={t("appearance.customizer.density_default", {
                defaultValue: "Default Density",
              })}
              value={effectiveOptions.density_default ?? "comfortable"}
              onChange={(val) =>
                updateOptionsField("density_default", val as DensityDefault)
              }
              options={[
                {
                  value: "compact",
                  label: t("appearance.customizer.opt_density_compact", {
                    defaultValue: "Compact",
                  }),
                },
                {
                  value: "comfortable",
                  label: t("appearance.customizer.opt_density_comfortable", {
                    defaultValue: "Comfortable",
                  }),
                },
                {
                  value: "list_only",
                  label: t("appearance.customizer.opt_density_list_only", {
                    defaultValue: "List Only",
                  }),
                },
              ]}
            />
          </div>
        </AccordionSection>

        {/* 5. Login Page */}
        <AccordionSection
          id="login"
          title={t("appearance.customizer.section.login", {
            defaultValue: "Login Page",
          })}
          isOpen={openSections.login}
          onToggle={toggleSection}
        >
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-medium">
                {t("appearance.customizer.login_bg_type", {
                  defaultValue: "Background Type",
                })}
              </label>
              <InheritanceBadge
                show={scope === "domain"}
                inherited={isOptionInherited("login_background")}
                onReset={() => handleResetOptionField("login_background")}
                inheritedLabel={inheritedLabel}
                resetLabel={resetLabel}
              />
            </div>
            <VisualOptionGroup
              ariaLabel={t("appearance.customizer.login_bg_type", {
                defaultValue: "Background Type",
              })}
              value={loginBg.type ?? "solid"}
              onChange={(val) =>
                updateOptionsField("login_background", {
                  ...loginBg,
                  type: val as "solid" | "gradient" | "image",
                })
              }
              options={[
                {
                  value: "solid",
                  label: t("appearance.customizer.opt_bg_solid", {
                    defaultValue: "Solid",
                  }),
                },
                {
                  value: "gradient",
                  label: t("appearance.customizer.opt_bg_gradient", {
                    defaultValue: "Gradient",
                  }),
                },
                {
                  value: "image",
                  label: t("appearance.customizer.opt_bg_image", {
                    defaultValue: "Image",
                  }),
                },
              ]}
            />
          </div>

          {loginBg.type === "image" ? (
            <div className="space-y-1.5">
              <label className="inline-flex min-h-11 md:min-h-0 items-center gap-1.5 rounded-md border border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--background))] px-3 py-1.5 text-xs font-medium hover:bg-[var(--console-surface-hover,var(--muted))] transition-colors cursor-pointer console-press">
                <Upload className="h-3.5 w-3.5" />
                <span>
                  {uploadingField === "login_bg"
                    ? t("appearance.customizer.uploading", {
                        defaultValue: "Uploading...",
                      })
                    : t("appearance.customizer.upload_login_bg", {
                        defaultValue: "Upload Background Image",
                      })}
                </span>
                <input
                  type="file"
                  accept="image/*"
                  className="sr-only"
                  onChange={(e) => void handleUploadAsset(e, "login_bg")}
                />
              </label>
              {loginBg.value && (
                <Input
                  value={loginBg.value}
                  onChange={(e) =>
                    updateOptionsField("login_background", {
                      ...loginBg,
                      value: e.target.value,
                    })
                  }
                />
              )}
            </div>
          ) : (
            <div className="space-y-2">
              <div className="space-y-1">
                <span className="text-xs font-medium text-muted-foreground">
                  {t("appearance.customizer.login_bg_presets", {
                    defaultValue: "预设配色",
                  })}
                </span>
                <div className="grid grid-cols-4 gap-1.5">
                  {(loginBg.type === "gradient"
                    ? LOGIN_BG_GRADIENT_PRESETS
                    : LOGIN_BG_SOLID_PRESETS
                  ).map((preset) => {
                    const selected = loginBg.value === preset.value;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() =>
                          updateOptionsField("login_background", {
                            type: preset.type,
                            value: preset.value,
                          })
                        }
                        className={`console-press flex flex-col items-center gap-1 rounded-md border p-1.5 text-[10px] transition-colors cursor-pointer ${
                          selected
                            ? "border-[var(--console-ink,var(--primary))] bg-[var(--console-surface-selected,var(--muted))] ring-1 ring-[var(--console-ink,var(--primary))]"
                            : "border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--background))] hover:border-[var(--console-border-strong,var(--border))]"
                        }`}
                      >
                        <span
                          className="h-5 w-full rounded border border-border/40"
                          style={
                            preset.type === "gradient"
                              ? { backgroundImage: preset.value }
                              : { backgroundColor: preset.value }
                          }
                        />
                        <span className="truncate w-full text-center">
                          {t(preset.labelKey, {
                            defaultValue: preset.defaultLabel,
                          })}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium">
                  {t("appearance.customizer.login_bg_value", {
                    defaultValue: "Background Value",
                  })}
                </label>
                <Input
                  value={loginBg.value ?? ""}
                  placeholder={
                    loginBg.type === "gradient"
                      ? "linear-gradient(135deg, var(--um-ground) 0%, var(--um-surface-muted) 100%)"
                      : "var(--um-ground)"
                  }
                  onChange={(e) =>
                    updateOptionsField("login_background", {
                      ...loginBg,
                      value: e.target.value,
                    })
                  }
                />
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label className="text-xs font-medium">
                {t("appearance.customizer.login_tagline_zh", {
                  defaultValue: "Login Tagline (zh-CN)",
                })}
              </label>
              <InheritanceBadge
                show={scope === "domain"}
                inherited={isOptionInherited("login_tagline")}
                onReset={() => handleResetOptionField("login_tagline")}
                inheritedLabel={inheritedLabel}
                resetLabel={resetLabel}
              />
            </div>
            <Input
              value={optionsDraft.login_tagline?.["zh-CN"] ?? ""}
              placeholder={
                scope === "domain"
                  ? effectiveOptions.login_tagline?.["zh-CN"] || ""
                  : ""
              }
              onChange={(e) =>
                updateOptionsField("login_tagline", {
                  ...(optionsDraft.login_tagline ?? {}),
                  "zh-CN": e.target.value,
                })
              }
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium">
              {t("appearance.customizer.login_tagline_en", {
                defaultValue: "Login Tagline (en)",
              })}
            </label>
            <Input
              value={optionsDraft.login_tagline?.en ?? ""}
              placeholder={
                scope === "domain"
                  ? effectiveOptions.login_tagline?.en || ""
                  : ""
              }
              onChange={(e) =>
                updateOptionsField("login_tagline", {
                  ...(optionsDraft.login_tagline ?? {}),
                  en: e.target.value,
                })
              }
            />
          </div>
        </AccordionSection>
      </div>
    </div>
  );
}
