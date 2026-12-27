import { createORPCClient, onError } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { AppRouterClient } from "@taskroom/api/routers/index";
import { reportPlanLimit } from "./plan-limit";
export const api: AppRouterClient = createORPCClient(
  new RPCLink({
    url: () => `${window.location.origin}/api/rpc`,
    fetch: (request, init) =>
      fetch(request, { ...init, credentials: "same-origin" }),
    interceptors: [onError((error) => reportPlanLimit(error))],
  }),
);
// fetch rejects with a TypeError whose text depends on the browser.
const NETWORK_ERROR =
  /failed to fetch|load failed|network ?error|network request/i;
export function errorMessage(error: unknown): string {
  if (error instanceof TypeError && NETWORK_ERROR.test(error.message))
    return "通信できませんでした。接続を確かめて、もう一度お試しください。";
  return error instanceof Error
    ? error.message
    : "処理に失敗しました。再試行してください。";
}
export function tooManyRequests(error: unknown) {
  return (error as { code?: unknown } | null)?.code === "TOO_MANY_REQUESTS";
}
export function unauthorized(error: unknown) {
  return (
    !!error &&
    typeof error === "object" &&
    (("status" in error && error.status === 401) ||
      ("code" in error && error.code === "UNAUTHORIZED"))
  );
}
