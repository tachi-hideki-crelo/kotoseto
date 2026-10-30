const READ_ONLY_AFTER_FAILURES = 2;

const BASE_TIMEOUT_MS = 30_000;
const TIMEOUT_STEP_MS = 15_000;
const MAX_TIMEOUT_MS = 90_000;
const BASE_RETRY_MS = 5_000;
const MAX_RETRY_MS = 30_000;

// isInternetReachable は Android で一時的に false のまま残ることがあるため、
// 接続の有無（isConnected）だけで更新を止める。実際の到達性は通信の成否で判断する。
export function isNetworkOnline(state: { isConnected?: boolean }): boolean {
  return state.isConnected !== false;
}

// 失敗が続くほど待ち時間を延ばし、遅い回線でも取得を完了できるようにする。
export function snapshotTimeoutMs(failures: number): number {
  return Math.min(
    BASE_TIMEOUT_MS + Math.max(0, failures) * TIMEOUT_STEP_MS,
    MAX_TIMEOUT_MS,
  );
}

// 障害中に全端末が一定間隔で再試行し続けないよう、指数バックオフにする。
export function retryDelayMs(failures: number): number {
  return Math.min(BASE_RETRY_MS * 2 ** Math.max(0, failures - 1), MAX_RETRY_MS);
}

export function isReadOnlyAfter(failures: number): boolean {
  return failures >= READ_ONLY_AFTER_FAILURES;
}

// Errors are often wrapped (oRPC, fetch); look a few causes deep, which also
// stops on a circular cause.
function someCause(
  cause: unknown,
  match: (error: object & { name?: unknown; message?: unknown }) => boolean,
): boolean {
  let current: unknown = cause;
  for (let depth = 0; depth < 5 && current; depth++) {
    if (typeof current !== "object") return false;
    if (match(current)) return true;
    current = "cause" in current ? current.cause : null;
  }
  return false;
}

export function isTimeoutError(cause: unknown): boolean {
  return someCause(
    cause,
    (error) => error.name === "TimeoutError" || error.name === "AbortError",
  );
}

// expo/fetch は接続できないとき "fetch failed: ..." の英語の文を投げ、React Native の
// fetch は "Network request failed" を投げる。どちらも画面にはそのまま出さない。
export function isUnreachableError(cause: unknown): boolean {
  return someCause(cause, (error) => {
    const message = String(error.message ?? "");
    return (
      message.startsWith("fetch failed:") ||
      message === "Network request failed"
    );
  });
}

export function refreshFailureMessage(cause: unknown, fallback: string) {
  if (isTimeoutError(cause))
    return "通信がタイムアウトしました。再試行しています";
  if (isUnreachableError(cause))
    return "サーバーに接続できません。再試行しています";
  return fallback;
}

// Android はバックグラウンドのアプリの通信を止めることがある。その間の取得は行わず、
// 失敗しても接続不良として数えない（数えると復帰時に閲覧のみになってしまう）。
export function isForegroundState(state: string | null | undefined): boolean {
  return state !== "background";
}
