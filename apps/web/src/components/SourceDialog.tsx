import { useQuery } from "@tanstack/react-query";
import type { Snapshot } from "@taskroom/shared";
import { useState } from "react";
import { api, errorMessage } from "../lib/api";
import { messageFoldLabel, useReportedMessage } from "../lib/reported-messages";
import { AttachmentList, Avatar, MessageText, Modal } from "./common";
import { MessageFold } from "./MessageFold";
export default function SourceDialog({
  id,
  snapshot,
  onClose,
}: {
  id: string;
  snapshot: Snapshot;
  onClose: () => void;
}) {
  const { data, error, isPending } = useQuery({
    // Older source posts can be outside the snapshot's recent-message window.
    // A new revision must not keep rendering an edited or deleted cached source.
    queryKey: ["source-message", snapshot.user.id, id, snapshot.serverTime],
    queryFn: ({ signal }) => api.messages.get({ id }, { signal }),
    retry: false,
  });
  const reported = useReportedMessage(snapshot.user.id, id);
  const [open, setOpen] = useState(false);
  const foldLabel = data
    ? messageFoldLabel({
        own: data.message.authorId === snapshot.user.id,
        deleted: !!data.message.deletedAt,
        blocked: !!snapshot.blockedUserIds?.includes(data.message.authorId),
        reported,
      })
    : null;
  const content = data && (
    <>
      <p className="message-body">
        <MessageText body={data.message.body} />
      </p>
      <AttachmentList attachments={data.attachments} />
    </>
  );
  return (
    <Modal title="元のチャット" onClose={onClose}>
      <div className="modal-body stack-form">
        {isPending ? (
          <p>投稿を読み込み中…</p>
        ) : error ? (
          <p role="alert" className="form-error">
            {errorMessage(error)}
          </p>
        ) : (
          data && (
            <>
              <div className="message-meta">
                <Avatar
                  person={snapshot.people.find(
                    (p) => p.id === data.message.authorId,
                  )}
                />
                <strong>
                  {snapshot.people.find((p) => p.id === data.message.authorId)
                    ?.name ?? "元メンバー"}
                </strong>
                <time>
                  {new Date(data.message.createdAt).toLocaleString("ja-JP", {
                    timeZone: "Asia/Tokyo",
                  })}
                </time>
              </div>
              {foldLabel ? (
                <MessageFold
                  label={foldLabel}
                  open={open}
                  onOpenChange={setOpen}
                >
                  {content}
                </MessageFold>
              ) : (
                content
              )}
              <p className="form-hint">
                {
                  snapshot.projects.find((p) => p.id === data.message.projectId)
                    ?.name
                }{" "}
                の投稿。投稿の変更は作成済みのタスクには反映されません。
              </p>
            </>
          )
        )}
      </div>
    </Modal>
  );
}
