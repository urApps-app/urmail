import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { usePluginConfig } from "./use-plugin-config";
import { getPluginConfig, savePluginConfig } from "./api";
import type { PluginConfigResponse } from "./types";
vi.mock("./api", () => ({
  getPluginConfig: vi.fn(),
  savePluginConfig: vi.fn(),
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("@/lib/api/use-api-error-message", () => ({
  useApiErrorMessage: () => () => "unavailable",
}));
const first = { config_version: '"a"', config: { label: "initial" } };
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.restoreAllMocks();
});
it("requires a successful versioned baseline and refuses empty fallback writes", async () => {
  vi.mocked(getPluginConfig)
    .mockRejectedValueOnce(new Error("503"))
    .mockResolvedValueOnce({ config: {} })
    .mockResolvedValueOnce(first);
  const { result } = renderHook(() => usePluginConfig("one", true));
  await waitFor(() => expect(result.current.error).toBe("unavailable"));
  expect(await result.current.save()).toBe(false);
  act(() => result.current.reload());
  await waitFor(() =>
    expect(result.current.error).toBe("console.config.invalid"),
  );
  expect(await result.current.save()).toBe(false);
  act(() => result.current.reload());
  await waitFor(() => expect(result.current.ready).toBe(true));
  expect(result.current.canSave).toBe(false);
  expect(savePluginConfig).not.toHaveBeenCalled();
});
it("ignores late reads from the previous app and retains edits on a conflict", async () => {
  let resolve!: (v: PluginConfigResponse) => void;
  vi.mocked(getPluginConfig)
    .mockReturnValueOnce(
      new Promise((r) => {
        resolve = r;
      }),
    )
    .mockResolvedValueOnce(first);
  vi.mocked(savePluginConfig).mockRejectedValueOnce({ status: 412 });
  const { result, rerender } = renderHook((id) => usePluginConfig(id, true), {
    initialProps: "one",
  });
  expect(await result.current.save()).toBe(false);
  rerender("two");
  await waitFor(() => expect(result.current.ready).toBe(true));
  await act(async () =>
    resolve({ config_version: '"old"', config: { label: "late" } }),
  );
  expect(result.current.draft.label).toBe("initial");
  act(() => result.current.change({ label: "edited" }));
  await act(async () => {
    expect(await result.current.save()).toBe(false);
  });
  expect(savePluginConfig).toHaveBeenCalledWith(
    "two",
    { label: "edited" },
    '"a"',
    undefined,
  );
  expect(result.current.draft.label).toBe("edited");
  expect(result.current.error).toBe("console.config.conflict");
  expect(result.current.canSave).toBe(false);
});
it.each(["reset", "clear"])(
  "requires confirmation for %s and adopts the returned baseline",
  async (intent) => {
    const edit = intent === "reset" ? { label: "new" } : {};
    vi.mocked(getPluginConfig).mockResolvedValueOnce({
      ...first,
      decryption_reset_required: intent === "reset",
    });
    vi.mocked(savePluginConfig).mockResolvedValueOnce({
      config_version: '"b"',
      config: edit,
    });
    vi.spyOn(window, "confirm")
      .mockReturnValueOnce(false)
      .mockReturnValueOnce(true);
    const { result } = renderHook(() => usePluginConfig("one", true));
    await waitFor(() => expect(result.current.ready).toBe(true));
    act(() => result.current.change(edit));
    await act(async () => {
      expect(await result.current.save()).toBe(false);
    });
    expect(savePluginConfig).not.toHaveBeenCalled();
    await act(async () => {
      expect(await result.current.save()).toBe(true);
    });
    expect(savePluginConfig).toHaveBeenCalledWith("one", edit, '"a"', intent);
    expect(result.current.canSave).toBe(false);
    expect(result.current.reset).toBe(false);
  },
);
it("protects invalid JSON as an unsaved edit and never submits the last valid object", async () => {
  vi.mocked(getPluginConfig).mockResolvedValueOnce(first);
  vi.mocked(savePluginConfig).mockResolvedValueOnce({
    config_version: '"b"',
    config: { ops_user_ids: [] },
  });
  vi.spyOn(window, "confirm").mockReturnValue(false);
  const { result } = renderHook(() => usePluginConfig("one", true));
  await waitFor(() => expect(result.current.ready).toBe(true));
  act(() => result.current.invalidate());
  expect(result.current.allowDiscard()).toBe(false);
  act(() => result.current.change({ ops_user_ids: [123] }));
  expect(result.current.canSave).toBe(true);
  act(() => result.current.invalidate());
  expect(result.current.canSave).toBe(false);
  expect(await result.current.save()).toBe(false);
  expect(savePluginConfig).not.toHaveBeenCalled();
  act(() => result.current.change({ ops_user_ids: [] }));
  await act(async () => {
    expect(await result.current.save()).toBe(true);
  });
  expect(savePluginConfig).toHaveBeenCalledWith(
    "one",
    { ops_user_ids: [] },
    '"a"',
    undefined,
  );
});
