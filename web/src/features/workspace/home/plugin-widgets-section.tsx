import { WorkspaceUIActions } from "@/features/workspace/ui-actions";

/** App-provided `home.widgets` panels (sandboxed iframes). */
export function PluginWidgetsSection() {
  return (
    <div
      data-testid="home-plugin-widgets"
      className="empty:hidden motion-safe:animate-in motion-safe:fade-in-0 duration-200"
    >
      <WorkspaceUIActions point="home.widgets" display="panel" context={{}} />
    </div>
  );
}
