import { describe, expect, it } from "vitest";
import { ApiRequestError } from "@/lib/api/client";
import { shouldRetryQueryError } from "./query-client";

describe("shouldRetryQueryError", () => {
  it("never retries 4xx ApiRequestError responses", () => {
    for (const status of [400, 401, 403, 404, 409, 422, 429]) {
      const err = new ApiRequestError(status, { error: { code: "ERR" } });
      expect(shouldRetryQueryError(0, err)).toBe(false);
    }
  });

  it("retries once on 5xx ApiRequestError and transient network errors", () => {
    const serverErr = new ApiRequestError(503, {
      error: { code: "UNAVAILABLE" },
    });
    expect(shouldRetryQueryError(0, serverErr)).toBe(true);
    expect(shouldRetryQueryError(1, serverErr)).toBe(false);

    const netErr = new TypeError("Failed to fetch");
    expect(shouldRetryQueryError(0, netErr)).toBe(true);
    expect(shouldRetryQueryError(1, netErr)).toBe(false);
  });
});
