import { PluginCapabilityBindingsPanel } from "../plugin-capability-bindings-panel";
import { PluginCollectionsPanel } from "../plugin-collections-panel";
import { PluginPipelinePanel } from "../plugin-pipeline-panel";
import { PluginRemotePanel } from "../plugin-remote-panel";
import { PluginRuntimeStatusPanel } from "../plugin-runtime-status-panel";
import { PluginServiceGrantPanel } from "../plugin-service-grant-panel";
import { PluginSyncPanel } from "../plugin-sync-panel";
import type { ExtendedPluginRecord } from "../types";

export function PluginIntegrationPanel({
  plugin,
}: {
  plugin: ExtendedPluginRecord;
}) {
  return (
    <div className="space-y-6" data-testid="plugin-integration-tab">
      <PluginCollectionsPanel plugin={plugin} />
      <PluginServiceGrantPanel plugin={plugin} />
      <PluginRemotePanel plugin={plugin} />
      <PluginCapabilityBindingsPanel plugin={plugin} />
      <PluginPipelinePanel plugin={plugin} />
      <PluginRuntimeStatusPanel plugin={plugin} />
      <PluginSyncPanel plugin={plugin} />
    </div>
  );
}
