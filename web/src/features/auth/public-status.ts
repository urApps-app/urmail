import { useCallback, useEffect, useState } from "react";
import { request } from "@/lib/api/client";

interface HealthEvidence {
  quarantined?: boolean;
  workers_held?: boolean;
  db?: string;
  status?: string;
  sieve_outbound_gate_ready?: boolean;
}

function readHealth(health: HealthEvidence) {
  return {
    quarantined: health.quarantined === true,
    workersHeld: health.workers_held === true,
    failure:
      health.db === "unavailable" || health.sieve_outbound_gate_ready === false,
    complete:
      health.status === "ok" &&
      health.db === "ok" &&
      typeof health.quarantined === "boolean" &&
      typeof health.workers_held === "boolean",
  };
}

/** Keep explicit warnings across outages. Never infer readiness from a failed probe. */
export function usePublicStatus() {
  const [revision, setRevision] = useState(0);
  const retry = useCallback(() => setRevision((x) => x + 1), []);
  const [status, setStatus] = useState({
    ...readHealth({}),
    loaded: false,
    lastSuccess: 0,
    error: null as string | null,
  });
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setInterval(retry, 45_000);
    void request<HealthEvidence>("/api/v1/healthz", {
      signal: controller.signal,
      cache: "no-store",
    })
      .then((health) => {
        if (controller.signal.aborted) return;
        const next = readHealth(health);
        setStatus((prev) => ({
          ...next,
          loaded: true,
          lastSuccess: next.complete ? Date.now() : prev.lastSuccess,
          error: next.complete ? null : "incomplete",
          quarantined: next.quarantined || (!next.complete && prev.quarantined),
          failure: next.failure || (!next.complete && prev.failure),
          workersHeld: next.workersHeld || (!next.complete && prev.workersHeld),
        }));
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        const { details, code } = (err ?? {}) as {
          details?: HealthEvidence;
          code?: string;
        };
        const evidence = readHealth(details ?? {});
        setStatus((prev) => ({
          ...prev,
          complete: false,
          loaded: true,
          error: code ?? "unavailable",
          quarantined: prev.quarantined || evidence.quarantined,
          failure: prev.failure || evidence.failure,
          workersHeld: prev.workersHeld || evidence.workersHeld,
        }));
      });
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [revision, retry]);
  return { ...status, retry };
}
