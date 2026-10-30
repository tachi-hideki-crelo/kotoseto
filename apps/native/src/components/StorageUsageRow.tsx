import { formatStorageBytes } from "@taskroom/shared";
import { useFocusEffect } from "expo-router";
import { useCallback, useState } from "react";
import { api } from "../lib/api";
import { SettingsInfoRow } from "./SettingsMenu";

export function StorageUsageRow() {
  const [usage, setUsage] = useState<{
      usedBytes: number;
      limitBytes: number;
    } | null>(null),
    [failed, setFailed] = useState(false);
  // The settings screen stays mounted under its sub-screens, so reload the
  // usage each time it comes back into focus (after uploads or deletions).
  useFocusEffect(
    useCallback(() => {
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
    }, []),
  );
  return (
    <SettingsInfoRow
      icon="summary"
      title="添付の容量"
      description={
        usage
          ? `${formatStorageBytes(usage.usedBytes)} / ${formatStorageBytes(usage.limitBytes)} 使用中（ホストのプロジェクトの合計）`
          : failed
            ? "容量を読み込めませんでした"
            : "読み込んでいます"
      }
    />
  );
}
