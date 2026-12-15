import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { WebmailMessageList } from "./webmail-message-list";
import type { MessageSummary } from "@/features/mailbox/mailbox-api";

afterEach(() => cleanup());

function msg(uid: number): MessageSummary {
  return {
    uid,
    subject: `s${uid}`,
    from: [{ name: "a", email: "a@example.test" }],
    date: "2026-11-09T00:00:00Z",
    flags: [],
    size: 10,
  };
}

function renderList(onSelectionCountChange: (count: number) => void) {
  return render(
    <WebmailMessageList
      folderName="Inbox"
      messages={[msg(1), msg(2)]}
      activeUid={null}
      onSelectMessage={vi.fn()}
      density="comfortable"
      sort="date"
      order="desc"
      onSortChange={vi.fn()}
      onSelectionCountChange={onSelectionCountChange}
    />,
  );
}

it("reports selection count changes for the mobile FAB yield", () => {
  const onSelectionCountChange = vi.fn();
  renderList(onSelectionCountChange);
  // 初始 0
  expect(onSelectionCountChange).toHaveBeenLastCalledWith(0);
  // 全选 → 上报 2
  fireEvent.click(screen.getByTestId("select-all-button"));
  expect(onSelectionCountChange).toHaveBeenLastCalledWith(2);
  // 批量条激活
  expect(screen.getByTestId("webmail-bulk-bar")).toBeTruthy();
  // 再点全选取消 → 上报 0
  fireEvent.click(screen.getByTestId("select-all-button"));
  expect(onSelectionCountChange).toHaveBeenLastCalledWith(0);
});

it("shows indeterminate state on partial selection and clears selection in one click", () => {
  const onSelectionCountChange = vi.fn();
  renderList(onSelectionCountChange);
  fireEvent.click(screen.getByTestId("mail-check-1"));
  expect(onSelectionCountChange).toHaveBeenLastCalledWith(1);
  const selectAll = screen.getByTestId("select-all-button");
  expect(selectAll.getAttribute("aria-checked")).toBe("mixed");
  // Clicking indeterminate checkbox exits multi-select instead of selecting all
  fireEvent.click(selectAll);
  expect(onSelectionCountChange).toHaveBeenLastCalledWith(0);
  expect(screen.queryByTestId("webmail-bulk-bar")).toBeNull();
});

it("clears selection when switching folder or quick filter and only selects visible filtered rows", () => {
  const unreadMsg: MessageSummary = { ...msg(10), flags: [] };
  const readMsg: MessageSummary = { ...msg(11), flags: ["\\Seen"] };
  const onSelectionCountChange = vi.fn();
  const { rerender } = render(
    <WebmailMessageList
      folderName="Inbox"
      activeFolderEnc="INBOX"
      messages={[unreadMsg, readMsg]}
      activeUid={null}
      onSelectMessage={vi.fn()}
      density="comfortable"
      sort="date"
      order="desc"
      onSortChange={vi.fn()}
      onSelectionCountChange={onSelectionCountChange}
    />,
  );

  // Switch to Unread quick filter (client-side) and select all -> only 1 visible row selected
  fireEvent.click(screen.getByTestId("quick-filter-unread"));
  fireEvent.click(screen.getByTestId("select-all-button"));
  expect(onSelectionCountChange).toHaveBeenLastCalledWith(1);

  // Switching folder clears stale selection
  rerender(
    <WebmailMessageList
      folderName="Sent"
      activeFolderEnc="Sent"
      messages={[unreadMsg, readMsg]}
      activeUid={null}
      onSelectMessage={vi.fn()}
      density="comfortable"
      sort="date"
      order="desc"
      onSortChange={vi.fn()}
      onSelectionCountChange={onSelectionCountChange}
    />,
  );
  expect(onSelectionCountChange).toHaveBeenLastCalledWith(0);
  expect(screen.queryByTestId("webmail-bulk-bar")).toBeNull();
});
