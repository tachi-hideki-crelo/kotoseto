import type { Attachment, Message, Snapshot } from "@taskroom/shared";

export interface FetchedMessage {
  message: Message;
  attachments: Attachment[];
}

export function taskSource(
  snapshot: Snapshot | null,
  messageId: string | undefined,
  fetched: FetchedMessage | null,
): FetchedMessage | null {
  if (!messageId) return null;
  const cached = snapshot?.messages.find((message) => message.id === messageId);
  const remote = fetched?.message.id === messageId ? fetched : null;
  const message = cached ?? remote?.message;
  if (!message) return null;
  const attachments =
    snapshot?.attachments.filter(
      (file) => file.targetType === "message" && file.targetId === messageId,
    ) ?? [];
  for (const file of remote?.attachments ?? []) {
    if (
      file.targetType === "message" &&
      file.targetId === messageId &&
      !attachments.some((item) => item.id === file.id)
    )
      attachments.push(file);
  }
  return { message, attachments };
}

// A chat post becomes the task description as is; the title is left for the user to write.
export function taskDraftFromSource(source: Pick<Message, "body"> | undefined) {
  return { title: "", description: source?.body ?? "" };
}
