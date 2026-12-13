/**
 * The composer with its mailbox connections already resolved (review F21 /
 * decision Q5 A). The workbench and both mail popouts render this component,
 * so a popped-out letter behaves exactly like a docked one: server-managed
 * undo, undo delay, draft trashing, external source accounts, cache
 * invalidation and the AI source all come from the same layer.
 */
import {
  WebmailComposeDock,
  type WebmailComposeDockProps,
} from "./webmail-compose-dock";
import { useComposeConnections } from "../hooks/use-compose-connections";

export type ConnectedComposeDockProps = Omit<
  WebmailComposeDockProps,
  "identities" | "mailboxSettings" | "snippets"
>;

export function ConnectedComposeDock({
  onTrashDraft,
  onMailChanged,
  ...props
}: ConnectedComposeDockProps) {
  const connections = useComposeConnections({
    draftFolderEnc: props.draftFolderEnc,
  });
  return (
    <WebmailComposeDock
      {...props}
      {...connections}
      // Callers may keep their own richer trash/invalidate behaviour (the
      // workbench shows a "moved to Trash" notice with undo); otherwise the
      // shared connection layer handles it.
      onTrashDraft={onTrashDraft ?? connections.onTrashDraft}
      onMailChanged={onMailChanged ?? connections.onMailChanged}
    />
  );
}
