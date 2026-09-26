import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { AppRouterClient } from "@taskroom/api/routers/index";
export const api: AppRouterClient = createORPCClient(
  new RPCLink({
    url: () => `${window.location.origin}/api/rpc`,
    fetch: (request, init) =>
      fetch(request, { ...init, credentials: "same-origin" }),
  }),
);
export function errorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : "処理に失敗しました。再試行してください。";
}
export function unauthorized(error: unknown) {
  return (
    !!error &&
    typeof error === "object" &&
    (("status" in error && error.status === 401) ||
      ("code" in error && error.code === "UNAUTHORIZED"))
  );
}
