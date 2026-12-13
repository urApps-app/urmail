import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LegacyCertificatesRedirect, SitesPage } from "./sites-page";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string }) =>
      opts?.defaultValue ?? key,
  }),
}));

vi.mock("./caddy-sites-panel", () => ({
  CaddySitesPanel: () => <div>sites-panel</div>,
}));

vi.mock("./brand-hosts-panel", () => ({
  BrandHostsPanel: () => <div>hosts-panel</div>,
}));

vi.mock("./certificates-acme-panel", () => ({
  CertificatesAcmePanel: () => <div>certificates-panel</div>,
}));

function LocationProbe() {
  const location = useLocation();
  return (
    <div data-testid="location">
      {location.pathname}
      {location.search}
    </div>
  );
}

function renderAt(initialEntry: string) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <LocationProbe />
      <Routes>
        <Route
          path="/console/certificates"
          element={<LegacyCertificatesRedirect />}
        />
        <Route path="/console/sites" element={<SitesPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("SitesPage", () => {
  afterEach(() => {
    cleanup();
  });

  it("switches sites, hosts, and certificates from the tab query", async () => {
    renderAt("/console/sites?tab=hosts&keep=1");
    expect(await screen.findByText("hosts-panel")).toBeTruthy();
    expect(screen.queryByText("sites-panel")).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "证书与 ACME" }));
    expect(await screen.findByText("certificates-panel")).toBeTruthy();
    expect(screen.getByTestId("location").textContent).toContain(
      "tab=certificates",
    );
    expect(screen.getByTestId("location").textContent).toContain("keep=1");
  });

  it("falls back to sites when the tab is unknown", async () => {
    renderAt("/console/sites?tab=nope&keep=1");
    expect(await screen.findByText("sites-panel")).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByTestId("location").textContent).toContain("tab=sites");
    });
    expect(screen.getByTestId("location").textContent).toContain("keep=1");
    expect(screen.getByTestId("location").textContent).not.toContain("nope");
  });

  it("redirects the legacy certificates route and keeps other query params", async () => {
    renderAt("/console/certificates?foo=1");
    expect(await screen.findByText("certificates-panel")).toBeTruthy();
    expect(screen.getByTestId("location").textContent).toBe(
      "/console/sites?foo=1&tab=certificates",
    );
  });
});
