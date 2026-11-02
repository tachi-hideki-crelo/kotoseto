import { type ReactNode, useState } from "react";

// 本文と添付を畳む。名前とアバターは呼び出し側が出したままにする。
export function MessageFold({
  label,
  onOpenChange,
  children,
}: {
  label: string;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="message-fold">
      <button
        type="button"
        className="message-fold-button"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          onOpenChange?.(!open);
        }}
      >
        <span>{label}</span> <span>{open ? "隠す" : "表示する"}</span>
      </button>
      {open && children}
    </div>
  );
}
