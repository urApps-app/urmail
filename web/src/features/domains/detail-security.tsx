import { DomainAuthorityPanel } from "./domain-authority-panel";
import { DomainTransportPanel } from "./domain-transport-panel";
import type { DomainItem } from "./types";

export function DetailSecurity({ domain }: { domain: DomainItem }) {
  return (
    <div className="space-y-6">
      <DomainTransportPanel domain={domain} />
      <DomainAuthorityPanel domain={domain} />
    </div>
  );
}
