import { describe, expect, it } from "vitest";
import { clampedWidgetRefreshMs } from "./provider-widgets";

/**
 * Regression for F-4b2c8ef472: a plugin-controlled refresh_seconds used to
 * drive unbounded polling (1s storms) and timer overflow above 2^31 ms.
 */
describe("clampedWidgetRefreshMs", () => {
  it("returns false for missing or non-positive values", () => {
    expect(clampedWidgetRefreshMs(undefined)).toBe(false);
    expect(clampedWidgetRefreshMs(null)).toBe(false);
    expect(clampedWidgetRefreshMs(0)).toBe(false);
    expect(clampedWidgetRefreshMs(-5)).toBe(false);
    expect(clampedWidgetRefreshMs(Number.NaN)).toBe(false);
  });

  it("clamps sub-15s values up to the 15s floor", () => {
    expect(clampedWidgetRefreshMs(1)).toBe(15_000);
    expect(clampedWidgetRefreshMs(10)).toBe(15_000);
  });

  it("clamps huge values down to the 1h ceiling (no timer overflow)", () => {
    expect(clampedWidgetRefreshMs(999999999)).toBe(3_600_000);
  });

  it("keeps in-range values as milliseconds", () => {
    expect(clampedWidgetRefreshMs(30)).toBe(30_000);
    expect(clampedWidgetRefreshMs(3600)).toBe(3_600_000);
  });
});
