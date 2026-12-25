import { QueryClient } from "@tanstack/react-query";
import { ApiRequestError, clearApiEtagCache } from "@/lib/api/client";
import { subscribeAuthSync } from "@/lib/auth-sync";

export function shouldRetryQueryError(
  failureCount: number,
  error: unknown,
): boolean {
  if (failureCount >= 1) return false;
  if (error instanceof ApiRequestError) {
    return error.status < 400 || error.status >= 500;
  }
  if (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    typeof (error as { status?: unknown }).status === "number"
  ) {
    const status = (error as { status: number }).status;
    if (status >= 400 && status < 500) return false;
  }
  return true;
}

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      retry: shouldRetryQueryError,
      refetchOnWindowFocus: false,
    },
  },
});

/**
 * Purge all in-memory client caches (React Query + API ETag revalidation cache)
 * on login, logout, or account switch so no stale data bleeds across users.
 */
export function purgeClientSessionCaches(): void {
  clearApiEtagCache();
  queryClient.clear();
}

// Keep all open tabs synchronized when another tab logs in or out.
subscribeAuthSync(() => {
  purgeClientSessionCaches();
});
