import {
  assertAttachmentTotal,
  fetchAttachmentAsOutgoing,
  MAX_SEND_ATTACHMENT_BYTES,
  MAX_SEND_ATTACHMENTS,
  MAX_SEND_TOTAL_ATTACHMENT_BYTES,
  type MessageDetail,
  type OutgoingAttachment,
} from "@/features/mailbox/mailbox-api";

/** Same attachment caps as the workbench forward path. A capped set is refused. */
export async function loadOutgoingAttachments(
  folder: string,
  uid: number,
  detail: MessageDetail,
): Promise<OutgoingAttachment[]> {
  const attachments = detail.attachments ?? [];
  if (detail.attachments_capped || attachments.length > MAX_SEND_ATTACHMENTS) {
    throw new Error("Incomplete attachment set");
  }
  if (
    attachments.reduce((total, item) => total + item.size, 0) >
    MAX_SEND_TOTAL_ATTACHMENT_BYTES
  ) {
    throw new Error("ATTACHMENT_TOO_LARGE");
  }
  const outgoing: OutgoingAttachment[] = [];
  for (const attachment of attachments) {
    if (attachment.size > MAX_SEND_ATTACHMENT_BYTES) {
      throw new Error("ATTACHMENT_TOO_LARGE");
    }
    const file = await fetchAttachmentAsOutgoing(
      folder,
      uid,
      attachment.part_id,
      attachment.filename,
      attachment.content_type,
      detail.uid_validity,
    );
    outgoing.push({
      ...file,
      content_id: attachment.content_id,
      inline: attachment.inline,
    });
    assertAttachmentTotal(outgoing);
  }
  return outgoing;
}
