import { Navigate, useLocation } from "react-router-dom";
import { legacyPopoutTarget } from "./popout-url";

/** Immediate compatibility redirect. Drops body, attachments and tokens. */
export function LegacyMailPopoutRedirect({
  kind,
}: {
  kind: "read" | "compose";
}) {
  const { search } = useLocation();
  return <Navigate to={legacyPopoutTarget(kind, search)} replace />;
}
