import { draftSaveFailure, taskDraftVersionKey } from "@taskroom/shared";
import { operationFor, type PendingOperation } from "./operation";

// Saving a draft so that nothing typed is lost, whatever happened elsewhere:
// - The draft it updates was changed or deleted on another device: the input
//   is kept as a new draft ("separate").
// - A resent save replayed a draft deleted since: it is saved once more under
//   a new operation.
// - A failed save resent unchanged reuses its operation, so it never makes a
//   second draft; the version found stale is remembered, so a retry goes
//   straight to keeping the input as a new draft.

export interface DraftSaveInput<F> {
  id?: string;
  version?: number;
  projectId: string | null;
  fields: F;
}

// What survives between tries, held by the screen (React refs fit).
export interface DraftSaveMemory {
  pending: { current: PendingOperation | null };
  fallback: { current: PendingOperation | null };
  stale: { current: string | null };
}

export async function saveDraftKeepingInput<
  F,
  T extends { id: string; version: number },
>({
  input,
  record,
  memory,
  save,
  newId,
}: {
  input: DraftSaveInput<F>;
  // The draft this form continues, if any.
  record: { id: string; version: number } | null;
  memory: DraftSaveMemory;
  save: (request: DraftSaveInput<F> & { operationId: string }) => Promise<T>;
  newId: () => string;
}): Promise<{ saved: T; separate: boolean }> {
  const { id: _id, version: _version, ...fresh } = input;
  // Keeps the input as a new draft, under its own operation.
  const saveFresh = async () => {
    memory.fallback.current = operationFor(
      memory.fallback.current,
      fresh,
      newId,
    );
    let saved: T;
    try {
      saved = await save({
        ...fresh,
        operationId: memory.fallback.current.id,
      });
    } catch (cause) {
      if (draftSaveFailure(cause, false) !== "retry") throw cause;
      memory.fallback.current = operationFor(null, fresh, newId);
      saved = await save({
        ...fresh,
        operationId: memory.fallback.current.id,
      });
    }
    memory.fallback.current = null;
    memory.stale.current = null;
    memory.pending.current = null;
    return { saved, separate: true };
  };
  if (record && memory.stale.current === taskDraftVersionKey(record))
    // Already known to be changed elsewhere: no need to ask again.
    return saveFresh();
  memory.pending.current = operationFor(memory.pending.current, input, newId);
  try {
    const saved = await save({
      ...input,
      operationId: memory.pending.current.id,
    });
    memory.pending.current = null;
    return { saved, separate: false };
  } catch (cause) {
    const failure = draftSaveFailure(cause, Boolean(record));
    if (failure === "fail") throw cause;
    if (failure === "retry") {
      memory.pending.current = operationFor(null, input, newId);
      const saved = await save({
        ...input,
        operationId: memory.pending.current.id,
      });
      memory.pending.current = null;
      return { saved, separate: false };
    }
    if (record) memory.stale.current = taskDraftVersionKey(record);
    return saveFresh();
  }
}
