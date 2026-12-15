import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { useTranslation } from "react-i18next";

function TranslatedProbe() {
  const { t, i18n } = useTranslation();
  return (
    <div data-testid="i18n-probe">
      {i18n.isInitialized ? "init" : "uninit"}:{t("state.loading")}:
      {t("plugin.urmail-mcp.name", { defaultValue: "MCP Server" })}
    </div>
  );
}

describe("I18nProvider", () => {
  beforeEach(() => {
    vi.resetModules();
    window.localStorage.clear();
  });

  it("initializes i18next even when the catalogue fetch fails", async () => {
    vi.doMock("@/lib/api/client", () => ({
      request: vi.fn().mockRejectedValue(new Error("502 Bad Gateway")),
      clearApiEtagCacheForPathPrefix: vi.fn(),
    }));

    const { I18nProvider } = await import("./providers");

    render(
      <I18nProvider>
        <TranslatedProbe />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("i18n-probe").textContent).toContain(
        "init:state.loading",
      );
    });
  });

  it("refreshI18nCatalogue clears caches, refetches, and re-renders subscribers", async () => {
    window.localStorage.setItem("urmail.locale", "zh-CN");
    const requestMock = vi
      .fn()
      .mockResolvedValueOnce({ "state.loading": "加载中" })
      .mockResolvedValueOnce({
        "state.loading": "加载中",
        "plugin.urmail-mcp.name": "MCP 服务",
      });
    const clearPrefixMock = vi.fn();

    vi.doMock("@/lib/api/client", () => ({
      request: requestMock,
      clearApiEtagCacheForPathPrefix: clearPrefixMock,
    }));

    const { I18nProvider, refreshI18nCatalogue } = await import("./providers");

    render(
      <I18nProvider initialLocale="zh-CN">
        <TranslatedProbe />
      </I18nProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId("i18n-probe").textContent).toContain(
        "init:加载中:MCP Server",
      );
    });

    await act(async () => {
      await refreshI18nCatalogue("zh-CN");
    });

    expect(clearPrefixMock).toHaveBeenCalledWith("/api/v1/i18n/");
    expect(requestMock).toHaveBeenCalledWith("/api/v1/i18n/zh-CN", {
      cache: "no-cache",
    });
    await waitFor(() => {
      expect(screen.getByTestId("i18n-probe").textContent).toContain(
        "init:加载中:MCP 服务",
      );
    });
  });
});
