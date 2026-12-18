import type { RefObject } from "react";
import { useTranslation } from "react-i18next";
import {
  Calendar,
  CheckSquare,
  FileText,
  Home,
  Laptop,
  LogIn,
  Mail,
  Moon,
  PenSquare,
  Smartphone,
  Sun,
  Users,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { PreviewView } from "./types";

export function CustomizerPreview({
  previewViewport,
  setPreviewViewport,
  previewView,
  setPreviewView,
  previewColorMode,
  setPreviewColorMode,
  previewOnly,
  iframeRef,
  postPreviewSnapshot,
}: {
  previewViewport: "desktop" | "mobile";
  setPreviewViewport: (next: "desktop" | "mobile") => void;
  previewView: PreviewView;
  setPreviewView: (next: PreviewView) => void;
  previewColorMode: "light" | "dark";
  setPreviewColorMode: (next: "light" | "dark") => void;
  previewOnly: boolean;
  iframeRef: RefObject<HTMLIFrameElement | null>;
  postPreviewSnapshot: () => void;
}) {
  const { t } = useTranslation();
  const toolbarTrayClass =
    "inline-flex items-center gap-0.5 rounded-md border border-[var(--console-border,var(--border))] bg-[var(--console-canvas,var(--muted))] p-0.5";
  const toolbarSegmentClass = (active: boolean) =>
    cn(
      "h-11 md:h-6 px-2.5 md:px-2 text-xs font-medium shadow-none console-press",
      active
        ? "bg-[var(--console-surface,var(--card))] text-foreground shadow-[var(--console-shadow-card,none)] hover:bg-[var(--console-surface,var(--card))]"
        : "text-muted-foreground hover:text-foreground hover:bg-transparent",
    );
  return (
    <div
      className={cn(
        "flex-1 min-h-0 min-w-0 flex-col overflow-hidden bg-[var(--console-canvas,var(--muted))]",
        previewOnly ? "flex" : "hidden lg:flex",
      )}
    >
      <div className="shrink-0 max-h-[28dvh] overflow-y-auto lg:max-h-none lg:overflow-visible flex flex-wrap items-center justify-between gap-2 border-b border-[var(--console-border,var(--border))] bg-[var(--console-surface,var(--card))] px-4 py-2">
        <div className={toolbarTrayClass}>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={toolbarSegmentClass(previewViewport === "desktop")}
            onClick={() => setPreviewViewport("desktop")}
          >
            <Laptop className="mr-1.5 h-3.5 w-3.5" />
            {t("appearance.customizer.preview_desktop", {
              defaultValue: "Desktop",
            })}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={toolbarSegmentClass(previewViewport === "mobile")}
            onClick={() => setPreviewViewport("mobile")}
          >
            <Smartphone className="mr-1.5 h-3.5 w-3.5" />
            {t("appearance.customizer.preview_mobile", {
              defaultValue: "Mobile",
            })}
          </Button>
        </div>

        <div className={cn(toolbarTrayClass, "flex-wrap")}>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={toolbarSegmentClass(previewView === "home")}
            onClick={() => setPreviewView("home")}
          >
            <Home className="mr-1.5 h-3.5 w-3.5" />
            {t("appearance.customizer.preview_home", {
              defaultValue: "首页",
            })}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={toolbarSegmentClass(
              previewView === "webmail" || previewView === "mail",
            )}
            onClick={() => setPreviewView("mail")}
          >
            <Mail className="mr-1.5 h-3.5 w-3.5" />
            {t("appearance.customizer.preview_mail", {
              defaultValue: "邮件",
            })}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={toolbarSegmentClass(previewView === "compose")}
            onClick={() => setPreviewView("compose")}
          >
            <PenSquare className="mr-1.5 h-3.5 w-3.5" />
            {t("appearance.customizer.preview_compose", {
              defaultValue: "写信",
            })}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={toolbarSegmentClass(previewView === "calendar")}
            onClick={() => setPreviewView("calendar")}
          >
            <Calendar className="mr-1.5 h-3.5 w-3.5" />
            {t("appearance.customizer.preview_calendar", {
              defaultValue: "日历",
            })}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={toolbarSegmentClass(previewView === "tasks")}
            onClick={() => setPreviewView("tasks")}
          >
            <CheckSquare className="mr-1.5 h-3.5 w-3.5" />
            {t("appearance.customizer.preview_tasks", {
              defaultValue: "任务",
            })}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={toolbarSegmentClass(previewView === "notes")}
            onClick={() => setPreviewView("notes")}
          >
            <FileText className="mr-1.5 h-3.5 w-3.5" />
            {t("appearance.customizer.preview_notes", {
              defaultValue: "笔记",
            })}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={toolbarSegmentClass(previewView === "contacts")}
            onClick={() => setPreviewView("contacts")}
          >
            <Users className="mr-1.5 h-3.5 w-3.5" />
            {t("appearance.customizer.preview_contacts", {
              defaultValue: "通讯录",
            })}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={toolbarSegmentClass(previewView === "login")}
            onClick={() => setPreviewView("login")}
          >
            <LogIn className="mr-1.5 h-3.5 w-3.5" />
            {t("appearance.customizer.preview_login", {
              defaultValue: "登录",
            })}
          </Button>
        </div>

        <div className={toolbarTrayClass}>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={toolbarSegmentClass(previewColorMode === "light")}
            onClick={() => setPreviewColorMode("light")}
          >
            <Sun className="mr-1.5 h-3.5 w-3.5" />
            {t("appearance.customizer.preview_light", {
              defaultValue: "Light",
            })}
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className={toolbarSegmentClass(previewColorMode === "dark")}
            onClick={() => setPreviewColorMode("dark")}
          >
            <Moon className="mr-1.5 h-3.5 w-3.5" />
            {t("appearance.customizer.preview_dark", {
              defaultValue: "Dark",
            })}
          </Button>
        </div>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            const el = iframeRef.current;
            el?.contentWindow?.location.reload();
          }}
        >
          {t("appearance.customizer.retry_preview")}
        </Button>
      </div>

      <div className="flex-1 min-h-0 bg-[var(--console-canvas,var(--muted))] bg-[radial-gradient(var(--console-border)_1px,transparent_1px)] [background-size:16px_16px] p-1 lg:p-4 flex flex-col items-center overflow-hidden">
        <iframe
          ref={iframeRef}
          title={t("appearance.customizer.preview_iframe_title", {
            defaultValue: "Appearance Preview",
          })}
          src="/console/appearance/preview-frame?embedded=1"
          onLoad={postPreviewSnapshot}
          className={cn(
            "w-full flex-1 min-h-0 rounded-lg border border-[var(--console-border,var(--border))] bg-background shadow-[var(--console-shadow-card,none)] transition-[max-width] duration-200",
            previewViewport === "mobile" && "max-w-[420px]",
          )}
        />
      </div>
    </div>
  );
}
