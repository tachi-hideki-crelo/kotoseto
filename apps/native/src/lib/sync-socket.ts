// サーバーの SyncRoom（/api/sync）から届く「変更あり」の通知を受け取るための補助関数。
const BASE_RECONNECT_MS = 3_000;
const MAX_RECONNECT_MS = 30_000;
export const REFRESH_DEBOUNCE_MS = 300;

export function syncSocketUrl(origin: string, projectId: string): string {
  const url = new URL("/api/sync", origin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  if (projectId) url.searchParams.set("projectId", projectId);
  return url.toString();
}

// ユーザー全体の購読（空文字）と、参加している各プロジェクトを購読する。
export function syncScopes(projectIds: readonly string[]): string[] {
  return ["", ...new Set(projectIds)];
}

// 切断が続くほど間隔を延ばし、障害中に全端末が再接続し続けないようにする。
export function reconnectDelayMs(attempt: number, random = Math.random) {
  const base = Math.min(
    BASE_RECONNECT_MS * 2 ** Math.max(0, attempt),
    MAX_RECONNECT_MS,
  );
  return base + random() * 2_000;
}

// 変更通知とアクセス権の取り消しは再取得すべき。それ以外（pong など）は無視する。
export function shouldRefreshOnMessage(data: unknown): boolean {
  if (typeof data !== "string" || data === "pong") return false;
  try {
    const message: unknown = JSON.parse(data);
    return (
      !!message &&
      typeof message === "object" &&
      "type" in message &&
      (message.type === "changed" || message.type === "access-revoked")
    );
  } catch {
    return false;
  }
}
