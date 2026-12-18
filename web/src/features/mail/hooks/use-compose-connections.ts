/**
 * Connection layer for the shared composer (review F21 / decision Q5 A).
 *
 * `WebmailComposeDock` stays pure UI/state; everything that talks to the
 * mailbox — identities, snippets, external source accounts, undo delay,
 * draft trashing, cache invalidation — is resolved here so the workbench and
 * both mail popouts share one implementation.
 */
import { useCallback, useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  getMailboxAddress,
  getMailboxSettings,
  hasMailboxSession,
  listFolders,
  listMailboxIdentities,
  listMailboxSnippets,
  mailboxTransfer,
  type MailboxAISource,
  type MailboxIdentity,
  type MailboxSettingsView,
  type MailboxSnippet,
  type OutgoingAttachment,
} from "@/features/mailbox/mailbox-api";
import { useWorkspaceTheme } from "@/features/workspace/workspace-theme-context";
import { workspaceKeys } from "@/lib/query/workspace-keys";
import { resolveSpecialFolder } from "../lib/special-folders";
import {
  loadSourceAccounts,
  sendSourceMail,
  type SourceAccount,
} from "../mail-sources";

/** Same key the appearance preferences write; the popout reads it directly. */
export const UNDO_SEND_DELAY_STORAGE_KEY = "urmail.webmail.undo_send_delay";
/**
 * `useWebmailPreferences` dispatches an event named after the storage key for
 * same-window updates; the `storage` event only fires in other windows/tabs.
 */
const UNDO_SEND_DELAY_CHANGED_EVENT = UNDO_SEND_DELAY_STORAGE_KEY;

const UNDO_DELAY_CHOICES = [0, 5, 10, 30] as const;
const DEFAULT_UNDO_DELAY_SECONDS = 5;

export function readUndoSendDelaySeconds(): number {
  if (typeof window === "undefined") return DEFAULT_UNDO_DELAY_SECONDS;
  try {
    const raw = Number(
      window.localStorage.getItem(UNDO_SEND_DELAY_STORAGE_KEY) ??
        String(DEFAULT_UNDO_DELAY_SECONDS),
    );
    return (UNDO_DELAY_CHOICES as readonly number[]).includes(raw)
      ? raw
      : DEFAULT_UNDO_DELAY_SECONDS;
  } catch {
    return DEFAULT_UNDO_DELAY_SECONDS;
  }
}

export interface ComposeConnectionsOptions {
  /** Draft folder of the composer, when the caller already knows it. */
  draftFolderEnc?: string;
}

export interface ComposeConnections {
  identities: MailboxIdentity[];
  mailboxSettings: MailboxSettingsView | null;
  snippets: MailboxSnippet[];
  externalAccounts: SourceAccount[];
  serverManagedUndo: boolean;
  undoDelaySeconds: number;
  onSendExternal: (
    account: SourceAccount,
    payload: {
      to: string[];
      cc: string[];
      bcc: string[];
      subject: string;
      html: string;
      text: string;
      inReplyTo?: string;
      attachments: OutgoingAttachment[];
      aiSource?: MailboxAISource;
    },
  ) => Promise<void>;
  onTrashDraft: (
    uid: number,
    validity: number,
    folder?: string,
  ) => Promise<boolean>;
  onMailChanged: () => void;
}

export function useComposeConnections(
  options: ComposeConnectionsOptions = {},
): ComposeConnections {
  const { draftFolderEnc } = options;
  const queryClient = useQueryClient();
  const mailboxScope = (getMailboxAddress() || "").toLowerCase();
  const signedIn = hasMailboxSession();
  const safeMode = useWorkspaceTheme()?.safeMode?.active === true;

  const settingsQuery = useQuery({
    queryKey: ["webmail", "settings", mailboxScope],
    queryFn: () => getMailboxSettings(),
    staleTime: 60_000,
    retry: false,
    enabled: signedIn,
  });
  const identitiesQuery = useQuery({
    queryKey: ["webmail", "identities", mailboxScope],
    queryFn: () => listMailboxIdentities(),
    staleTime: 60_000,
    retry: false,
    enabled: signedIn,
  });
  const snippetsQuery = useQuery({
    queryKey: ["webmail", "snippets", mailboxScope],
    queryFn: () => listMailboxSnippets(),
    staleTime: 60_000,
    retry: false,
    enabled: signedIn,
  });
  const sourceAccountsQuery = useQuery({
    queryKey: [
      ...workspaceKeys.appContributions(mailboxScope),
      "mail-source-accounts",
    ],
    queryFn: ({ signal }) => loadSourceAccounts(signal),
    retry: false,
    staleTime: 10_000,
    enabled: signedIn && !safeMode,
  });

  const [undoDelaySeconds, setUndoDelaySeconds] = useState(
    readUndoSendDelaySeconds,
  );
  useEffect(() => {
    const sync = () => setUndoDelaySeconds(readUndoSendDelaySeconds());
    window.addEventListener("storage", sync);
    window.addEventListener(UNDO_SEND_DELAY_CHANGED_EVENT, sync);
    return () => {
      window.removeEventListener("storage", sync);
      window.removeEventListener(UNDO_SEND_DELAY_CHANGED_EVENT, sync);
    };
  }, []);

  // Same invalidation set the workbench used before the connection layer.
  const onMailChanged = useCallback(() => {
    void queryClient.invalidateQueries({
      queryKey: ["webmail", "scheduled", mailboxScope],
    });
    void queryClient.invalidateQueries({ queryKey: ["webmail", "messages"] });
    void queryClient.invalidateQueries({ queryKey: workspaceKeys.foldersAll });
    void queryClient.invalidateQueries({ queryKey: ["thread-members"] });
  }, [queryClient, mailboxScope]);

  const onTrashDraft = useCallback(
    async (
      uid: number,
      validity: number,
      originalFolder?: string,
    ): Promise<boolean> => {
      if (!hasMailboxSession()) return false;
      let source = originalFolder ?? draftFolderEnc;
      if (!source) {
        const folders = await listFolders({ withCounts: false }).catch(
          () => null,
        );
        source = resolveSpecialFolder(
          folders?.folders ?? [],
          "\\Drafts",
          "Drafts",
        )?.name_enc;
      }
      if (!source) return false;
      const result = await mailboxTransfer(source, "trash", {
        draft_edit: true,
        uids: [uid],
        uid_validity: validity,
      });
      onMailChanged();
      const moved = (result.results ?? []).some(
        (row) => row.uid === uid && row.status === "success",
      );
      return moved && !result.uncertain;
    },
    [draftFolderEnc, onMailChanged],
  );

  const onSendExternal = useCallback(
    async (
      account: SourceAccount,
      payload: {
        to: string[];
        cc: string[];
        bcc: string[];
        subject: string;
        html: string;
        text: string;
        inReplyTo?: string;
        attachments: OutgoingAttachment[];
        aiSource?: MailboxAISource;
      },
    ) => {
      await sendSourceMail(account, {
        to: payload.to,
        cc: payload.cc,
        bcc: payload.bcc,
        subject: payload.subject,
        text_body: payload.text,
        html_body: payload.html || undefined,
        in_reply_to: payload.inReplyTo,
        attachments: payload.attachments.map((file) => ({
          filename: file.filename,
          content_type: file.content_type,
          content_b64: file.content_base64,
        })),
      });
      void queryClient.invalidateQueries({
        queryKey: [
          ...workspaceKeys.appContributions(mailboxScope),
          "mail-source-list",
        ],
      });
      onMailChanged();
    },
    [mailboxScope, onMailChanged, queryClient],
  );

  const externalAccounts =
    safeMode || sourceAccountsQuery.isError
      ? []
      : (sourceAccountsQuery.data ?? []);

  return {
    identities: identitiesQuery.data?.identities ?? [],
    mailboxSettings: settingsQuery.data ?? null,
    snippets: snippetsQuery.data?.snippets ?? [],
    externalAccounts,
    serverManagedUndo: signedIn,
    undoDelaySeconds,
    onSendExternal,
    onTrashDraft,
    onMailChanged,
  };
}
