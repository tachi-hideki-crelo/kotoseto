import { useQueryClient } from "@tanstack/react-query";
import {
  type Layout,
  planLimitErrorData,
  type Snapshot,
} from "@taskroom/shared";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { frontModal } from "../components/common";
import { api, errorMessage } from "./api";
import { type LayoutUpdate, LayoutWrites } from "./layout-writes";
import { reportPlanLimit } from "./plan-limit";

// A dialog that is open by now covers the app's toasts, so the reason goes with
// the prompt, which is drawn inside that dialog.
function showRefusal(error: unknown) {
  const message = errorMessage(error);
  if (frontModal()) reportPlanLimit(error, message);
  // One toast, however many queued changes the refusal cancelled.
  else toast.error(message, { id: "layout-refusal" });
}

export function useLayoutEditor(
  source: Snapshot | null | undefined,
  refresh: () => Promise<void>,
) {
  const client = useQueryClient();
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const key = source?.workspace
    ? `${source.user.id}:${source.workspace.id}`
    : "";
  const [pending, setPending] = useState<{
    key: string;
    layout: Layout;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const writes = useMemo(
    () =>
      new LayoutWrites({
        read: () => {
          const current = sourceRef.current;
          if (
            !current?.workspace ||
            `${current.user.id}:${current.workspace.id}` !== key
          )
            throw new Error("最新のワークスペースを確認してください");
          return { layout: current.layout, version: current.layoutVersion };
        },
        write: async (layout, version) => {
          const current = sourceRef.current;
          if (
            !navigator.onLine ||
            !current?.workspace ||
            `${current.user.id}:${current.workspace.id}` !== key
          )
            throw new Error(
              "オンラインで最新のワークスペースを確認してください",
            );
          const saved = await api.layout.save({
            workspaceId: current.workspace.id,
            layout,
            summaryCardsVersion: 2,
            version,
            operationId: crypto.randomUUID(),
          });
          return saved.version;
        },
        pending: (layout) => {
          const current = sourceRef.current;
          if (
            !current?.workspace ||
            `${current.user.id}:${current.workspace.id}` !== key
          )
            return;
          setSaving(Boolean(layout));
          if (layout) setPending({ key, layout });
          else {
            // Confirmed writes have already updated the query cache. Failed edits
            // roll back to that cache, then reload the authoritative server state.
            setPending(null);
            void refreshRef.current();
          }
        },
        confirm: (layout, version) => {
          client.setQueryData<Snapshot | null>(["workspace"], (current) =>
            current?.workspace &&
            `${current.user.id}:${current.workspace.id}` === key &&
            current.layoutVersion <= version
              ? { ...current, layout, layoutVersion: version }
              : current,
          );
        },
        error: (error) => {
          // save() finds a place for a plan limit's refusal.
          if (!planLimitErrorData(error)) toast.error(errorMessage(error));
        },
      }),
    [client, key],
  );
  useEffect(() => {
    setPending(null);
    setSaving(false);
  }, [key]);
  const save = (update: LayoutUpdate) => {
    // Everything outside the front dialog is inert, so the change was made in
    // that dialog, and the dialog shows a refusal itself while it is open.
    const origin = frontModal();
    try {
      const saved = writes.save(update);
      saved.catch((error) => {
        if (planLimitErrorData(error) && !origin?.isConnected)
          showRefusal(error);
      });
      return saved;
    } catch (error) {
      toast.error(errorMessage(error));
      return Promise.reject(error);
    }
  };
  return {
    snapshot:
      source && pending?.key === key
        ? { ...source, layout: pending.layout }
        : source,
    saving,
    save,
  };
}
