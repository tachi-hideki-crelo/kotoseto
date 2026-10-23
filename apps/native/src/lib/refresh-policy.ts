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

export function isTimeoutError(cause: unknown): boolean {
  let current: unknown = cause;
  for (let depth = 0; depth < 5 && current; depth++) {
    if (typeof current !== "object") return false;
    if (
      "name" in current &&
      (current.name === "TimeoutError" || current.name === "AbortError")
    )
      return true;
    current = "cause" in current ? current.cause : null;
  }
  return false;
}

export function refreshFailureMessage(cause: unknown, fallback: string) {
  return isTimeoutError(cause)
    ? "通信がタイムアウトしました。再試行しています"
    : fallback;
}

// Android はバックグラウンドのアプリの通信を止めることがある。その間の取得は行わず、
// 失敗しても接続不良として数えない（数えると復帰時に閲覧のみになってしまう）。
export function isForegroundState(state: string | null | undefined): boolean {
  return state !== "background";
}
