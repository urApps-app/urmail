import { render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { formatDocumentTitle, useDocumentTitle } from "./use-document-title";

function TitleProbe({
  title,
  brandName,
}: {
  title?: string | null;
  brandName?: string;
}) {
  useDocumentTitle(title, brandName ? { brandName } : undefined);
  return null;
}

describe("useDocumentTitle", () => {
  const initialTitle = document.title;

  afterEach(() => {
    document.title = initialTitle;
  });

  it("formats title while preserving the active workspace brand suffix", () => {
    expect(formatDocumentTitle("回收站", undefined, "首页 · Acme Mail")).toBe(
      "回收站 · Acme Mail",
    );
    expect(formatDocumentTitle("Notifications", "urMail Cloud", "")).toBe(
      "Notifications · urMail Cloud",
    );
    expect(formatDocumentTitle("Trash", undefined, "urMail")).toBe(
      "Trash · urMail",
    );
  });

  it("sets document.title on mount and restores on unmount if unchanged", () => {
    document.title = "首页 · urMail";
    const { unmount } = render(<TitleProbe title="通知中心" />);
    expect(document.title).toBe("通知中心 · urMail");

    unmount();
    expect(document.title).toBe("首页 · urMail");
  });

  it("does not clobber a newer route title on unmount", () => {
    document.title = "首页 · urMail";
    const { unmount } = render(<TitleProbe title="回收站" />);
    expect(document.title).toBe("回收站 · urMail");

    document.title = "邮件 · urMail";
    unmount();
    expect(document.title).toBe("邮件 · urMail");
  });
});
