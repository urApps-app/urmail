// history.state survives a reload. Fresh navigation (including a duplicated
// tab with cloned sessionStorage) must never share a writable branch.
let branch: string | undefined;
export function composerWindow() {
  if (branch) return branch;
  const nav = performance.getEntriesByType?.("navigation")[0] as
    PerformanceNavigationTiming | undefined;
  const restored = nav?.type === "reload" || nav?.type === "back_forward";
  branch = (restored && history.state?.urmailBranch) || crypto.randomUUID();
  return branch!;
}
export function persistComposerWindow() {
  const id = composerWindow();
  if (history.state?.urmailBranch !== id)
    history.replaceState({ ...history.state, urmailBranch: id }, "");
}
