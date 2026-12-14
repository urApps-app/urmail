import { WorkspaceUIActions } from "@/features/workspace/ui-actions";

/** App-provided `home.widgets` panels (sandboxed iframes). */
export function PluginWidgetsSection() {
  return (
    <div data-testid="home-plugin-widgets" className="ws-enter empty:hidden">
      <WorkspaceUIActions point="home.widgets" display="panel" context={{}} />
    </div>
  );
}
