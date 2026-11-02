import type { ReactNode } from "react";

// 本文と添付を畳む。名前とアバターは呼び出し側が出したままにする。開閉は呼び出し側が持つ。
export function MessageFold({
  label,
  open,
  onOpenChange,
  children,
}: {
  label: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <div className="message-fold">
      <button
        type="button"
        className="message-fold-button"
        aria-expanded={open}
        onClick={() => onOpenChange(!open)}
      >
        <span>{label}</span> <span>{open ? "隠す" : "表示する"}</span>
      </button>
      {open && children}
    </div>
  );
}
