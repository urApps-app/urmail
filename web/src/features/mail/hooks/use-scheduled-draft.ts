import { useRef, useState, useCallback } from "react";
import { ApiRequestError } from "@/lib/api/client";
import {
  scheduleSend,
  sendMessage,
  getSendReceiptByRequestKey,
  mailboxRequest,
  type ScheduledSendItem,
  type SendMessageRequest,
  type ScheduleSendRequest,
} from "@/features/mailbox/mailbox-api";

import {
  getMailboxAddress,
  getMailboxSessionGeneration,
  hasMailboxSession,
} from "@/features/mailbox/mailbox-session";

class SendFeedback extends Error {}

export function sendFailure(error: unknown) {
  if (error instanceof SendFeedback) return error.message;
  if (!(error instanceof ApiRequestError)) return;
  if (error.status === 401) return "webmail_next.send_login";
  if (
    error.code === "MAIL_SENDING_SUSPENDED" ||
    error.code === "MAILBOX_FROM_NOT_AUTHORIZED" ||
    error.code === "DRAFT_CHANGED" ||
    error.code === "DRAFT_SEND_LOCKED"
  )
    return "error." + error.code;
  if (error.code !== "COMPOSE_HOOK_REJECTED") return;
  const info = error.details as
    { queued?: boolean; stage?: string; category?: string } | undefined;
  if (info?.stage !== "preflight" || info.queued !== false) return;
  switch (info.category) {
    case "reject":
      return "webmail_next.send_rejected";
    case "defer":
      return "webmail_next.send_deferred";
    case "unavailable":
      return "webmail_next.send_unavailable";
  }
}

type Attempt = {
  key: string;
  body: ScheduleSendRequest;
  retry?: boolean;
  receiptId?: number;
  generation?: number;
};

function verifySession(owner: string | null, generation: number) {
  if (
    generation !== getMailboxSessionGeneration() ||
    owner !== getMailboxAddress() ||
    (owner && !hasMailboxSession())
  )
    throw new SendFeedback("webmail_next.send_login");
}
function slot(id: string) {
  return "urmail.intent." + JSON.stringify([getMailboxAddress(), id]);
}
function restore(id?: string): Attempt | null {
  if (!id) return null;
  try {
    const a = JSON.parse(sessionStorage.getItem(slot(id)) || "null");
    if (
      a &&
      typeof a.key === "string" &&
      /^[0-9a-f-]{36}$/.test(a.key) &&
      a.body?.draft_uid > 0 &&
      a.body?.draft_uidvalidity > 0
    )
      return { key: a.key, body: a.body, receiptId: a.receiptId };
  } catch {
    /* Storage is optional. */
  }
  return null;
}
function record(id: string | undefined, value: Attempt, clear: boolean) {
  if (!id) return;
  try {
    // A late response from an older composer must not erase a newer key.
    if ((clear || value.receiptId) && restore(id)?.key !== value.key) return;
    if (clear) sessionStorage.removeItem(slot(id));
    else {
      const { key, body, receiptId } = value;
      sessionStorage.setItem(
        slot(id),
        JSON.stringify({ key, body, receiptId }),
      );
    }
  } catch {
    /* In-memory protection remains active. */
  }
}

/** Persist only an opaque intention key, immutable draft reference and due time. */
export function useScheduledDraft(
  id?: string,
  uid?: number,
  validity?: number,
) {
  const [owner] = useState(getMailboxAddress);
  const [restored] = useState(() =>
    restore(uid && validity ? `draft:${validity}:${uid}` : id),
  );
  const attempt = useRef<Attempt | null>(restored);
  const acceptedGeneration = useRef<number | null>(null);
  const receiptSessionActive = useCallback(
    () =>
      acceptedGeneration.current === getMailboxSessionGeneration() &&
      getMailboxAddress() === owner &&
      (!owner || hasMailboxSession()),
    [owner],
  );
  const remember = (a: Attempt, clear = false) => {
    const ref = `draft:${a.body.draft_uidvalidity}:${a.body.draft_uid}`;
    for (const k of [ref, id]) record(k, a, clear);
    attempt.current = clear ? null : a;
  };
  // A paused or uncertain receipt remains a read-only recovery action.
  // A later missing row must never convert that action into a fresh POST.
  const resolveReceipt = (a: Attempt, item: ScheduledSendItem) => {
    if (
      !item?.id ||
      item.draft_uid !== a.body.draft_uid ||
      item.draft_uidvalidity !== a.body.draft_uidvalidity ||
      (a.receiptId && a.receiptId !== item.id)
    ) {
      throw new SendFeedback("webmail_next.schedule_check_unknown");
    }
    switch (item.status) {
      case "failed":
      case "cancelled":
        remember(a, true);
        throw new SendFeedback(
          item.last_error === "SCHEDULE_UNCERTAIN_ACKNOWLEDGED"
            ? "webmail_next.schedule_acknowledged"
            : "webmail_next.schedule_stopped",
        );
      case "pending":
      case "preparing":
      case "submitting":
      case "sent":
        if (
          item.status !== "pending" ||
          Number.isFinite(Date.parse(item.send_at))
        ) {
          acceptedGeneration.current = getMailboxSessionGeneration();
          remember(a, true);
          return item;
        }
    }
    a.receiptId = item.id;
    a.retry = false;
    remember(a);
    throw new SendFeedback(
      item.status === "review"
        ? "webmail_next.schedule_review_body"
        : "webmail_next.schedule_check_unknown",
    );
  };
  const submit = async (prepare: () => Promise<ScheduleSendRequest>) => {
    const generation = getMailboxSessionGeneration();
    let a = attempt.current;
    if (a && a.generation !== generation) a.retry = false;
    verifySession(owner, generation);
    if (a && (!a.retry || a.receiptId)) {
      const lookup = await mailboxRequest<{ items: ScheduledSendItem[] }>(
        "/api/v1/mailbox/scheduled-sends?lookup=key",
        { idempotencyKey: a.key, verifySource: true },
      );
      verifySession(owner, generation);
      const found = lookup.items[0];
      if (!found) {
        if (!a.receiptId) {
          a.retry = true;
          a.generation = generation;
        }
        throw new SendFeedback(
          a.receiptId
            ? "webmail_next.schedule_check_unknown"
            : "webmail_next.schedule_no_receipt",
        );
      }
      return resolveReceipt(a, found);
    }
    if (!a) {
      const body = await prepare();
      verifySession(owner, generation);
      a = { key: crypto.randomUUID(), body, generation };
      remember(a);
    }
    a.retry = false;
    try {
      const item = await scheduleSend(a.body, a.key);
      verifySession(owner, generation);
      return resolveReceipt(a, item);
    } catch (error) {
      verifySession(owner, generation);
      if (
        error instanceof ApiRequestError &&
        ((error.status < 500 && error.status !== 408 && error.status !== 401) ||
          (error.code === "COMPOSE_HOOK_REJECTED" && sendFailure(error)))
      )
        remember(a, true);
      throw error;
    }
  };
  return { submit, attempt, restored, receiptSessionActive };
}

/** Replay the same payload and key until the SMTP ledger records a decision. */
export function useDirectDraftSend() {
  const [owner] = useState(getMailboxAddress);
  const attempt = useRef<{ key: string; body: SendMessageRequest } | null>(
    null,
  );
  const submit = async (prepare: () => Promise<SendMessageRequest>) => {
    const generation = getMailboxSessionGeneration();
    verifySession(owner, generation);
    if (attempt.current) {
      const receipt = await getSendReceiptByRequestKey(attempt.current.key);
      verifySession(owner, generation);
      if (receipt?.status === "accepted") {
        attempt.current = null;
        return;
      }
      if (receipt?.status === "rejected") {
        attempt.current = null;
        throw new Error("Submission rejected");
      }
      if (receipt) throw new Error("Submission not confirmed");
    }
    if (!attempt.current) {
      const body = await prepare();
      verifySession(owner, generation);
      attempt.current = { key: crypto.randomUUID(), body };
    }
    try {
      const result = await sendMessage(
        attempt.current.body,
        attempt.current.key,
      );
      verifySession(owner, generation);
      if (!result.sent) {
        if (result.receipt?.status === "rejected") attempt.current = null;
        throw new Error("SMTP submission was not confirmed");
      }
      attempt.current = null;
    } catch (error) {
      verifySession(owner, generation);
      if (
        error instanceof ApiRequestError &&
        (error.status < 500 || !!sendFailure(error)) &&
        error.status !== 408 &&
        error.status !== 401 &&
        error.code !== "MAILBOX_SEND_UNCERTAIN"
      )
        attempt.current = null;
      throw error;
    }
  };
  return { submit, attempt };
}
