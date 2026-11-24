// What the task editor route shows while it opens a saved draft.
// The draft's project and assignee are checked against the workspace, so the
// form waits for both before it takes its starting values. Every wait ends:
// a failed draft fetch, a workspace that stopped loading without data
// (failed, or offline with nothing kept) and a signed-out session each show
// an error with a way back.

export interface LoadedDraft<T> {
  // loadKey of the person and draft it was fetched for.
  key: string;
  draft: T | null;
  error?: string;
  // Whether fetching again may work (a network or server trouble).
  retryable?: boolean;
}

export type DraftRouteState =
  | { kind: "none" }
  | { kind: "loading" }
  // gone: the draft no longer exists. retry: fetching it again may work.
  | { kind: "error"; message: string; gone: boolean; retry: boolean }
  | { kind: "ready" };

// A loaded draft belongs to one person: after an account switch the old one
// is never used while the new person's is fetched.
export function draftLoadKey(
  draftId: string | undefined,
  userId: string | null | undefined,
) {
  return draftId && userId ? `${userId}:${draftId}` : undefined;
}

export function draftRouteState<T>({
  draftId,
  userId,
  sessionPending,
  loaded,
  workspace,
}: {
  draftId: string | undefined;
  userId: string | null | undefined;
  sessionPending: boolean;
  loaded: LoadedDraft<T> | null;
  workspace: { hasData: boolean; loading: boolean; error: string | null };
}): DraftRouteState {
  if (!draftId) return { kind: "none" };
  const key = draftLoadKey(draftId, userId);
  // A session checked again while the draft is open keeps the form (and
  // what was typed); only a draft not loaded yet waits for the session.
  const loadedHere = Boolean(loaded && key && loaded.key === key);
  if (sessionPending && !loadedHere) return { kind: "loading" };
  if (!userId)
    return {
      kind: "error",
      message:
        "下書きを開くには、ログインしてください。ログインすると、この画面で自動的に開きます。",
      gone: false,
      retry: false,
    };
  if (!loaded || loaded.key !== key) return { kind: "loading" };
  if (loaded.error)
    return {
      kind: "error",
      message: loaded.error,
      gone: false,
      retry: Boolean(loaded.retryable),
    };
  if (!loaded.draft)
    return {
      kind: "error",
      message: "下書きが見つかりません。削除された可能性があります。",
      gone: true,
      retry: false,
    };
  if (workspace.hasData) return { kind: "ready" };
  if (workspace.loading) return { kind: "loading" };
  return {
    kind: "error",
    message:
      workspace.error ??
      "タスクの一覧を読み込めないため、下書きを開けません。通信できる状態でもう一度お試しください。",
    gone: false,
    retry: false,
  };
}

// The draft fetch answers NOT_FOUND for a draft deleted since (or never this
// person's): that is "gone", not a failure to show as an error.
export { isNotFoundError as isNotFound } from "@taskroom/shared";

// Network trouble (no answer, so no code) or a server that could not answer
// now may pass on another try; a refused or malformed request will not.
// Every answer the server gives (input checks included) carries a code, so
// only a request that got no answer at all lacks one.
const RETRYABLE_CODES = new Set([
  "INTERNAL_SERVER_ERROR",
  "BAD_GATEWAY",
  "SERVICE_UNAVAILABLE",
  "GATEWAY_TIMEOUT",
  "TIMEOUT",
  "TOO_MANY_REQUESTS",
]);
export function isRetryableFetchError(cause: unknown) {
  if (typeof cause !== "object" || cause === null || !("code" in cause))
    return true;
  // A browser or network error may carry a number code (an abort or timeout):
  // that is no answer from the server either.
  return typeof cause.code !== "string" || RETRYABLE_CODES.has(cause.code);
}
