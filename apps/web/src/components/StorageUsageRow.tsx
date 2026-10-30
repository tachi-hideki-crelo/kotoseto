import { formatStorageBytes } from "@taskroom/shared";
import { HardDrive } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { api } from "../lib/api";

type Usage = { usedBytes: number; limitBytes: number };

export default function StorageUsageRow() {
  const [usage, setUsage] = useState<Usage | null>(null),
    [failed, setFailed] = useState(false);
  const descriptionId = useId();
  useEffect(() => {
    let mounted = true;
    api.storage
      .usage()
      .then((next) => {
        if (!mounted) return;
        setUsage(next);
        setFailed(false);
      })
      .catch(() => {
        if (mounted) setFailed(true);
      });
    return () => {
      mounted = false;
    };
  }, []);
  const text = usage
    ? `${formatStorageBytes(usage.usedBytes)} / ${formatStorageBytes(usage.limitBytes)} 使用中（ホストのプロジェクトの合計）`
    : failed
      ? "容量を読み込めませんでした"
      : "読み込んでいます";
  return (
    <fieldset
      className="settings-menu-row settings-menu-static"
      aria-label="添付の容量"
      aria-describedby={descriptionId}
    >
      <span className="settings-menu-icon">
        <HardDrive size={22} aria-hidden />
      </span>
      <span className="settings-menu-copy">
        <strong>添付の容量</strong>
        <small id={descriptionId}>{text}</small>
      </span>
    </fieldset>
  );
}
