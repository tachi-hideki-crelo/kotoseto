export const SNAPSHOT_TIMEOUT_MS = 20_000;
export const READ_ONLY_AFTER_FAILURES = 2;

// isInternetReachable は Android で一時的に false のまま残ることがあるため、
// 接続の有無（isConnected）だけで更新を止める。実際の到達性は通信の成否で判断する。
export function isNetworkOnline(state: { isConnected?: boolean }): boolean {
  return state.isConnected !== false;
}

export function isTimeoutError(cause: unknown): boolean {
  return (
    !!cause &&
    typeof cause === "object" &&
    "name" in cause &&
    (cause.name === "TimeoutError" || cause.name === "AbortError")
  );
}

export function refreshFailureMessage(cause: unknown, fallback: string) {
  return isTimeoutError(cause)
    ? "通信がタイムアウトしました。再試行しています"
    : fallback;
}
