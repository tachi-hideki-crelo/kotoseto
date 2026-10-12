import type { ReactNode } from "react";
import { Button, Modal } from "./common";

export function ConfirmAction({
  title,
  children,
  confirmText,
  busy,
  disabled = false,
  error,
  onConfirm,
  onClose,
}: {
  title: string;
  children: ReactNode;
  confirmText: string;
  busy: boolean;
  disabled?: boolean;
  error?: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Modal
      title={title}
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <div className="modal-body stack-form">
        {children}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="task-delete-actions">
          <Button variant="outline" disabled={busy} onClick={onClose}>
            キャンセル
          </Button>
          <Button
            variant="destructive"
            disabled={busy || disabled}
            onClick={onConfirm}
          >
            {busy ? "処理中…" : confirmText}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
