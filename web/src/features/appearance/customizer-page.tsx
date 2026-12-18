import { Button } from "@/components/ui/button";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import {
  ChangeEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@/app/auth-context";
import {
  useConsoleBreadcrumb,
  useConsoleFullBleed,
  useOptionalConsoleDomain,
} from "@/app/console-context";
import { useToast } from "@/components/ui/toast";
import {
  isStepUpCancelled,
  useStepUpRetry,
} from "@/features/openplatform/use-step-up-retry";
import { useApiErrorMessage } from "@/lib/api/use-api-error-message";
import {
  discardAppearanceDraft,
  getAppearanceSettings,
  publishAppearance,
  resetDomainInheritance,
  saveAppearanceDraft,
  uploadAppearanceAsset,
} from "./api";
import { BUILTIN_DEFAULT_THEME_ID } from "./builtin-theme";
import { CustomizerControls } from "./customizer-controls";
import { CustomizerPreview } from "./customizer-preview";
import { CustomizerToolbar, type DomainSummary } from "./customizer-toolbar";
import {
  type AppearanceScope,
  AppearanceSettingsRecord,
  AppearanceSettingsResponse,
  PreviewFrameSnapshot,
  PreviewView,
  SiteIdentity,
  ThemeOptionsPayload,
  ThemeStyleVariation,
} from "./types";

function hasAnyDraft(res: AppearanceSettingsResponse | null): boolean {
  if (!res) return false;
  const { settings, theme_options } = res;
  return (
    settings.draft_theme_id != null ||
    settings.identity_draft != null ||
    theme_options.options_draft != null
  );
}

function mergeIdentity(
  base?: SiteIdentity | null,
  override?: SiteIdentity | null,
): SiteIdentity {
  const result: SiteIdentity = { ...(base ?? {}) };
  if (!override) return result;
  for (const [key, val] of Object.entries(override) as Array<
    [keyof SiteIdentity, string | undefined]
  >) {
    if (val !== undefined && val !== "") {
      result[key] = val;
    }
  }
  return result;
}

// A persisted pre-v3 draft may still contain retired layout properties.
function currentOptions(value: ThemeOptionsPayload): ThemeOptionsPayload {
  const copy = { ...value } as ThemeOptionsPayload & {
    layout?: unknown;
    extension_layout?: unknown;
  };
  delete copy.layout;
  delete copy.extension_layout;
  return copy;
}

function mergeOptions(
  base?: ThemeOptionsPayload | null,
  override?: ThemeOptionsPayload | null,
): ThemeOptionsPayload {
  const b = base ?? {};
  const o = override ?? {};
  return {
    ...b,
    ...o,
    login_background: o.login_background ?? b.login_background,
    login_tagline: {
      ...(b.login_tagline ?? {}),
      ...(o.login_tagline ?? {}),
    },
    custom: {
      ...(b.custom ?? {}),
      ...(o.custom ?? {}),
    },
  };
}

export function CustomizerPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { toast } = useToast();
  const errorMessage = useApiErrorMessage();
  const { withStepUp, stepUpDialog } = useStepUpRetry();
  const errorMessageRef = useRef(errorMessage);
  errorMessageRef.current = errorMessage;
  const { isSuperAdmin, domainScope, allowedDomainIds } = useAuth();
  const consoleDomain = useOptionalConsoleDomain();
  useConsoleFullBleed(true);
  useConsoleBreadcrumb(
    t("nav.appearance_customize", { defaultValue: "自定义外观" }),
  );

  const canManagePlatform = isSuperAdmin || domainScope === "all";
  const userOverrodeScopeRef = useRef(false);
  const [scope, setScope] = useState<AppearanceScope>(() => {
    if (consoleDomain?.selectedDomainId) return "domain";
    return canManagePlatform ? "platform" : "domain";
  });
  const [selectedDomainId, setSelectedDomainId] = useState<number | null>(
    () => consoleDomain?.selectedDomainId ?? null,
  );

  const domains = useMemo<DomainSummary[]>(() => {
    const raw = consoleDomain?.domains ?? [];
    const visible =
      domainScope === "selected"
        ? raw.filter((domain) => allowedDomainIds.includes(domain.id))
        : raw;
    return visible.map((domain) => ({
      id: domain.id,
      fqdn: domain.fqdn,
    }));
  }, [allowedDomainIds, consoleDomain?.domains, domainScope]);

  const [settingsRes, setSettingsRes] =
    useState<AppearanceSettingsResponse | null>(null);

  const [activeThemeTokens, setActiveThemeTokens] = useState<
    Record<string, unknown> | undefined
  >(undefined);
  const [identityDraft, setIdentityDraft] = useState<SiteIdentity>({});
  const [optionsDraft, setOptionsDraft] = useState<ThemeOptionsPayload>({});

  const [previewOnly, setPreviewOnly] = useState(false);
  const savedIdentity =
    settingsRes?.settings.identity_draft ??
    settingsRes?.settings.identity ??
    {};
  const savedOptions =
    settingsRes?.theme_options.options_draft ??
    settingsRes?.theme_options.options ??
    {};
  const snapshot = (value: unknown) =>
    JSON.stringify(value, (_key, v) => (v === "" ? undefined : v));
  const isDirty =
    !!settingsRes &&
    snapshot([identityDraft, optionsDraft]) !==
      snapshot([savedIdentity, savedOptions]);
  const leaveMessage = t("console.changes.leave");
  useUnsavedChanges(isDirty, leaveMessage);
  const loadID = useRef(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [uploadingField, setUploadingField] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const canSwitch = useCallback(
    () =>
      !saving &&
      !publishing &&
      !uploadingField &&
      (!isDirty || window.confirm(leaveMessage)),
    [isDirty, saving, publishing, uploadingField, leaveMessage],
  );
  const globalDomain = consoleDomain?.selectedDomainId ?? null;
  const previousDomain = useRef(globalDomain);
  useEffect(() => {
    if (previousDomain.current === globalDomain) return;
    previousDomain.current = globalDomain;
    if (globalDomain === selectedDomainId) return;
    if ((scope === "domain" || !userOverrodeScopeRef.current) && !canSwitch()) {
      consoleDomain?.setSelectedDomainId(selectedDomainId);
      return;
    }
    setSelectedDomainId(globalDomain);
    if (!userOverrodeScopeRef.current && globalDomain != null)
      setScope("domain");
  }, [canSwitch, consoleDomain, globalDomain, scope, selectedDomainId]);

  const [openSections, setOpenSections] = useState<Record<string, boolean>>({
    identity: true,
    theme: true,
    typography: false,
    login: false,
  });

  // Preview toolbar state
  const [previewViewport, setPreviewViewport] = useState<"desktop" | "mobile">(
    "desktop",
  );
  const [previewView, setPreviewView] = useState<PreviewView>("webmail");
  const [previewColorMode, setPreviewColorMode] = useState<"light" | "dark">(
    "light",
  );

  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  const toggleSection = useCallback((id: string) => {
    setOpenSections((prev) => {
      const nextOpen = !prev[id];
      if (id === "login" && nextOpen) {
        setPreviewView("login");
      }
      return { ...prev, [id]: nextOpen };
    });
  }, []);

  const loadSettings = useCallback(
    async (targetScope: AppearanceScope, domainId: number | null) => {
      const id = ++loadID.current;
      setSettingsRes(null);
      setIdentityDraft({});
      setOptionsDraft({});
      setActiveThemeTokens(undefined);
      if (targetScope === "domain" && !domainId) {
        setLoading(false);
        return;
      }
      setLoading(true);
      setLoadError(null);
      try {
        const res = await getAppearanceSettings(targetScope, domainId);
        if (id !== loadID.current) return;
        setSettingsRes(res);
        setIdentityDraft(
          res.settings.identity_draft ?? res.settings.identity ?? {},
        );
        setOptionsDraft(
          res.theme_options.options_draft ?? res.theme_options.options ?? {},
        );
        const loadedTokens = res.tokens ?? res.theme_tokens;
        if (
          loadedTokens &&
          typeof loadedTokens === "object" &&
          !Array.isArray(loadedTokens)
        ) {
          setActiveThemeTokens(loadedTokens);
        } else {
          setActiveThemeTokens(undefined);
        }
      } catch (err) {
        if (id === loadID.current) setLoadError(errorMessageRef.current(err));
      } finally {
        if (id === loadID.current) setLoading(false);
      }
    },
    [],
  );

  const targetID = scope === "domain" ? selectedDomainId : null;
  useEffect(() => {
    void loadSettings(scope, targetID);
    const active = loadID;
    return () => {
      active.current++;
    };
  }, [loadSettings, scope, targetID]);

  const effectiveIdentity = useMemo(() => {
    if (scope === "domain") {
      return mergeIdentity(
        settingsRes?.platform_baseline?.identity,
        identityDraft,
      );
    }
    return identityDraft;
  }, [identityDraft, scope, settingsRes]);

  const effectiveOptions = useMemo(() => {
    if (scope === "domain") {
      return mergeOptions(settingsRes?.platform_options?.options, optionsDraft);
    }
    return optionsDraft;
  }, [optionsDraft, scope, settingsRes]);

  const styleVariations = useMemo(
    () => settingsRes?.style_variations ?? [],
    [settingsRes?.style_variations],
  );

  const tokenBindings = useMemo(
    () => settingsRes?.token_bindings ?? undefined,
    [settingsRes?.token_bindings],
  );

  const previewSnapshot: PreviewFrameSnapshot = useMemo(
    () => ({
      type: "urmail:appearance-preview",
      view: previewView,
      colorMode: previewColorMode,
      viewport: previewViewport,
      themeId: BUILTIN_DEFAULT_THEME_ID,
      tokens: activeThemeTokens,
      styleVariations,
      tokenBindings,
      identity: effectiveIdentity,
      options: currentOptions(effectiveOptions),
    }),
    [
      activeThemeTokens,
      effectiveIdentity,
      effectiveOptions,
      previewColorMode,
      previewView,
      previewViewport,
      styleVariations,
      tokenBindings,
    ],
  );

  const postPreviewSnapshot = useCallback(() => {
    const win = iframeRef.current?.contentWindow;
    if (!win) return;
    win.postMessage(previewSnapshot, window.location.origin);
  }, [previewSnapshot]);

  useEffect(() => {
    postPreviewSnapshot();
  }, [postPreviewSnapshot]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (
        event.origin === window.location.origin &&
        event.data &&
        typeof event.data === "object" &&
        (event.data as { type?: unknown }).type ===
          "urmail:appearance-preview-ready"
      ) {
        postPreviewSnapshot();
      }
    };
    window.addEventListener("message", handleMessage);
    return () => {
      window.removeEventListener("message", handleMessage);
    };
  }, [postPreviewSnapshot]);

  const updateIdentityField = <K extends keyof SiteIdentity>(
    key: K,
    value: SiteIdentity[K],
  ) => {
    setIdentityDraft((prev) => ({ ...prev, [key]: value }));
  };

  const updateOptionsField = <K extends keyof ThemeOptionsPayload>(
    key: K,
    value: ThemeOptionsPayload[K],
  ) => {
    setOptionsDraft((prev) => ({ ...prev, [key]: value }));
  };

  const handleUploadAsset = async (
    event: ChangeEvent<HTMLInputElement>,
    target: "logo" | "favicon" | "login_bg",
  ) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    setUploadingField(target);
    try {
      const uploaded = await uploadAppearanceAsset(file);
      if (target === "logo") {
        setIdentityDraft((prev) => ({
          ...prev,
          logo_asset_sha256: uploaded.sha256,
          logo_url: uploaded.url,
        }));
      } else if (target === "favicon") {
        setIdentityDraft((prev) => ({
          ...prev,
          favicon_asset_sha256: uploaded.sha256,
          favicon_url: uploaded.url,
        }));
      } else {
        setOptionsDraft((prev) => ({
          ...prev,
          login_background: {
            type: "image",
            value: uploaded.url,
            asset_sha256: uploaded.sha256,
          },
        }));
      }
      toast({
        variant: "success",
        title: t("appearance.customizer.asset_uploaded", {
          defaultValue: "Asset uploaded",
        }),
      });
    } catch (err) {
      toast({
        variant: "destructive",
        title: t("appearance.customizer.upload_failed", {
          defaultValue: "Upload failed",
        }),
        description: errorMessage(err),
      });
    } finally {
      setUploadingField(null);
    }
  };

  const domainSelectionMissing = scope === "domain" && selectedDomainId == null;

  const handleSaveDraft = async (): Promise<
    AppearanceSettingsRecord | undefined
  > => {
    if (!settingsRes || saving || publishing) return;
    if (scope === "domain" && selectedDomainId == null) return undefined;
    setSaving(true);
    try {
      const savedRes = await saveAppearanceDraft({
        scope,
        domain_id: scope === "domain" ? selectedDomainId : null,
        expected_updated_at: settingsRes.settings.updated_at,
        theme_id: BUILTIN_DEFAULT_THEME_ID,
        identity_draft: identityDraft,
        options_draft: currentOptions(optionsDraft),
      });
      const savedSettings =
        savedRes &&
        typeof savedRes === "object" &&
        "settings" in savedRes &&
        savedRes.settings
          ? savedRes.settings
          : (savedRes as unknown as AppearanceSettingsRecord);
      const savedThemeOptions =
        savedRes && typeof savedRes === "object" && "theme_options" in savedRes
          ? savedRes.theme_options
          : undefined;
      setIdentityDraft(
        savedSettings.identity_draft ?? savedSettings.identity ?? {},
      );
      if (savedThemeOptions)
        setOptionsDraft(
          savedThemeOptions.options_draft ?? savedThemeOptions.options ?? {},
        );
      setSettingsRes((prev) =>
        prev
          ? {
              ...prev,
              settings: savedSettings,
              ...(savedThemeOptions
                ? { theme_options: savedThemeOptions }
                : {}),
            }
          : prev,
      );
      toast({
        variant: "success",
        title: t("appearance.customizer.draft_saved", {
          defaultValue: "Draft saved",
        }),
      });
      return savedSettings;
    } catch (err) {
      toast({
        variant: "destructive",
        title: t("appearance.customizer.save_failed", {
          defaultValue: "Failed to save draft",
        }),
        description: errorMessage(err),
      });
      return undefined;
    } finally {
      setSaving(false);
    }
  };

  const executePublish = async (baseline: AppearanceSettingsRecord) => {
    setPublishing(true);
    try {
      // Publishing a theme that carries code needs step-up; the backend
      // answers 403 STEP_UP_REQUIRED and we re-verify once, then retry.
      await withStepUp(
        (token) =>
          publishAppearance({
            scope,
            domain_id: scope === "domain" ? selectedDomainId : null,
            expected_revision: baseline.revision,
            expected_updated_at: baseline.updated_at,
            step_up_token: token,
          }),
        {
          title: t("appearance.customizer.publish_step_up_title", {
            defaultValue: "Confirm Publish",
          }),
          description: t("appearance.customizer.publish_step_up_desc", {
            defaultValue:
              "This theme can run code in the workspace. Verify your identity to publish it.",
          }),
        },
      );
      toast({
        variant: "success",
        title: t("appearance.customizer.published", {
          defaultValue: "Appearance published",
        }),
      });
      await loadSettings(scope, selectedDomainId);
    } catch (err) {
      if (isStepUpCancelled(err)) return;
      toast({
        variant: "destructive",
        title: t("appearance.customizer.publish_failed", {
          defaultValue: "Publish failed",
        }),
        description: errorMessage(err),
      });
    } finally {
      setPublishing(false);
    }
  };

  const handlePublishClick = async () => {
    if (scope === "domain" && selectedDomainId == null) return;
    if (!settingsRes || saving || publishing) return;
    let nextRevision = settingsRes.settings;
    if (isDirty) {
      const savedRevision = await handleSaveDraft();
      if (savedRevision === undefined) {
        return;
      }
      nextRevision = savedRevision;
    }

    await executePublish(nextRevision);
  };

  const handleDiscardDraft = async () => {
    if (!settingsRes || saving || publishing) return;
    if (isDirty) {
      if (!window.confirm(leaveMessage)) return;
      setIdentityDraft(savedIdentity);
      setOptionsDraft(savedOptions);
      return;
    }
    if (!window.confirm(t("appearance.customizer.delete_confirm"))) return;
    setSaving(true);
    try {
      await discardAppearanceDraft({
        expected_updated_at: settingsRes.settings.updated_at,
        scope,
        domain_id: scope === "domain" ? selectedDomainId : null,
      });
      toast({
        variant: "success",
        title: t("appearance.customizer.draft_discarded", {
          defaultValue: "Draft discarded",
        }),
      });
      await loadSettings(scope, selectedDomainId);
    } catch (err) {
      toast({
        variant: "destructive",
        title: t("appearance.customizer.discard_failed", {
          defaultValue: "Failed to discard draft",
        }),
        description: errorMessage(err),
      });
    } finally {
      setSaving(false);
    }
  };

  const handleResetInheritanceField = async (keys: string[]) => {
    if (scope !== "domain" || !selectedDomainId) return;
    setIdentityDraft((prev) => {
      const next = { ...prev };
      for (const k of keys) {
        delete next[k as keyof SiteIdentity];
      }
      return next;
    });
  };

  const handleResetOptionField = (key: keyof ThemeOptionsPayload) => {
    if (scope !== "domain" || !selectedDomainId) return;
    setOptionsDraft((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
  };

  const handleSelectStyleVariation = (variation: ThemeStyleVariation) => {
    setOptionsDraft((prev) => ({
      ...prev,
      ...(variation.default_options
        ? (variation.default_options as Partial<ThemeOptionsPayload>)
        : {}),
      style_variation: variation.id,
    }));
  };

  const handleResetAllInheritance = async () => {
    if (scope !== "domain" || !selectedDomainId) return;
    if (!canSwitch()) return;
    setSaving(true);
    try {
      await resetDomainInheritance({ domain_id: selectedDomainId });
      toast({
        variant: "success",
        title: t("appearance.customizer.inheritance_reset", {
          defaultValue: "Reset to platform defaults",
        }),
      });
      await loadSettings(scope, selectedDomainId);
    } catch (err) {
      toast({
        variant: "destructive",
        title: t("appearance.customizer.reset_failed", {
          defaultValue: "Failed to reset inheritance",
        }),
        description: errorMessage(err),
      });
    } finally {
      setSaving(false);
    }
  };

  const isFieldInherited = (key: keyof SiteIdentity): boolean => {
    if (scope !== "domain") return false;
    const val = identityDraft[key];
    return val === undefined || val === "";
  };

  const isOptionInherited = (key: keyof ThemeOptionsPayload): boolean => {
    if (scope !== "domain") return false;
    const val = optionsDraft[key];
    if (val === undefined) return true;
    if (typeof val === "object" && val !== null) {
      return Object.keys(val).length === 0;
    }
    return false;
  };

  const serverHasDraft = hasAnyDraft(settingsRes);
  const showUnpublishedBadge = isDirty || serverHasDraft;
  const platformBaselineIdentity = settingsRes?.platform_baseline?.identity;

  return (
    <div className="h-full flex-1 min-h-0 flex flex-col lg:flex-row overflow-hidden bg-[var(--console-canvas,var(--background))]">
      <div className="flex shrink-0 gap-1 border-b bg-background px-2 py-1 lg:hidden">
        <Button
          size="sm"
          className="flex-1"
          aria-pressed={!previewOnly}
          variant={previewOnly ? "ghost" : "secondary"}
          onClick={() => setPreviewOnly(false)}
        >
          {t("appearance.customizer.edit_view")}
        </Button>
        <Button
          size="sm"
          className="flex-1"
          aria-pressed={previewOnly}
          variant={previewOnly ? "secondary" : "ghost"}
          onClick={() => setPreviewOnly(true)}
        >
          {t("appearance.customizer.preview_view")}
        </Button>
      </div>
      {/* Left Panel: 380px Control Rail */}
      <div
        className={`${previewOnly ? "hidden lg:flex" : "flex"} overflow-y-auto lg:overflow-hidden flex-1 lg:flex-none w-full lg:w-[380px] lg:h-full flex-col border-b lg:border-b-0 lg:border-r border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--card))] min-h-0`}
      >
        <CustomizerToolbar
          saving={saving}
          publishing={publishing}
          loading={loading}
          scope={scope}
          canManagePlatform={canManagePlatform}
          domains={domains}
          selectedDomainId={selectedDomainId}
          showUnpublishedBadge={showUnpublishedBadge}
          localDirty={isDirty}
          onReload={() => {
            if (canSwitch()) void loadSettings(scope, targetID);
          }}
          persistDisabled={
            domainSelectionMissing || !settingsRes || !!uploadingField
          }
          platformScopeUnavailable={!canManagePlatform}
          onNavigateBack={() => navigate("/console")}
          onSaveDraft={() => void handleSaveDraft()}
          onPublish={() => void handlePublishClick()}
          onSelectPlatformScope={() => {
            if (scope === "platform" || !canSwitch()) return;
            userOverrodeScopeRef.current = true;
            setScope("platform");
          }}
          onSelectDomainScope={() => {
            if (scope === "domain" || !canSwitch()) return;
            userOverrodeScopeRef.current = true;
            setScope("domain");
          }}
          onDomainChange={(val) => {
            if (!canSwitch()) return;
            userOverrodeScopeRef.current = true;
            const next = Number(val);
            setSelectedDomainId(next);
            consoleDomain?.setSelectedDomainId(next);
          }}
          onDiscardDraft={() => void handleDiscardDraft()}
          onResetAllInheritance={() => void handleResetAllInheritance()}
        />
        <div
          className="contents"
          inert={loading || saving || publishing || !settingsRes}
        >
          <CustomizerControls
            loadError={loadError}
            openSections={openSections}
            toggleSection={toggleSection}
            scope={scope}
            isFieldInherited={isFieldInherited}
            handleResetInheritanceField={handleResetInheritanceField}
            identityDraft={identityDraft}
            platformBaselineIdentity={platformBaselineIdentity}
            updateIdentityField={updateIdentityField}
            effectiveIdentity={effectiveIdentity}
            uploadingField={uploadingField}
            handleUploadAsset={handleUploadAsset}
            styleVariations={styleVariations}
            effectiveOptions={effectiveOptions}
            isOptionInherited={isOptionInherited}
            handleResetOptionField={handleResetOptionField}
            updateOptionsField={updateOptionsField}
            handleSelectStyleVariation={handleSelectStyleVariation}
            optionsDraft={optionsDraft}
          />
        </div>
      </div>
      <CustomizerPreview
        previewOnly={previewOnly}
        previewViewport={previewViewport}
        setPreviewViewport={setPreviewViewport}
        previewView={previewView}
        setPreviewView={setPreviewView}
        previewColorMode={previewColorMode}
        setPreviewColorMode={setPreviewColorMode}
        iframeRef={iframeRef}
        postPreviewSnapshot={postPreviewSnapshot}
      />
      {stepUpDialog}
    </div>
  );
}
