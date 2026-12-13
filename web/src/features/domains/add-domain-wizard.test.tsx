import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AddDomainWizard } from "./add-domain-wizard";

const mockRequest = vi.hoisted(() => vi.fn());

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string }) =>
      opts?.defaultValue ?? key,
    i18n: { language: "zh-CN" },
  }),
}));

vi.mock("@/lib/api/client", () => ({
  request: mockRequest,
}));

vi.mock("@/lib/api/use-api-error-message", () => ({
  useApiErrorMessage: () => () => "REQUEST_FAILED",
}));

describe("AddDomainWizard", () => {
  afterEach(() => {
    cleanup();
    mockRequest.mockReset();
  });

  it("shows the first step when opened and does not fetch yet", async () => {
    render(<AddDomainWizard open onOpenChange={() => {}} />);

    expect(await screen.findByRole("dialog")).toBeTruthy();
    expect(screen.getByText("添加邮件域名向导")).toBeTruthy();
    expect(screen.getByText("1. 域名与模式")).toBeTruthy();
    expect(screen.getByPlaceholderText("example.com")).toBeTruthy();
    expect(screen.getByText("服务商 API 自动解析")).toBeTruthy();
    expect(mockRequest).not.toHaveBeenCalled();
  });
});
