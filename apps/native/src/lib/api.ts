import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { AppRouterClient } from "@taskroom/api/routers/index";
import { API_ORIGIN, authClient } from "./auth";
import { isUnreachableError } from "./refresh-policy";

export const api: AppRouterClient = createORPCClient(
  new RPCLink({
    url: `${API_ORIGIN}/api/rpc`,
    fetch: async (request, init) => {
      const cookie = await authClient.getCookie();
      const headers = new Headers(request.headers);
      if (cookie) headers.set("Cookie", cookie);
      return fetch(request, { ...init, headers, credentials: "omit" });
    },
  }),
);

export function isUnauthorized(error: unknown): boolean {
  return (
    !!error &&
    typeof error === "object" &&
    (("status" in error && error.status === 401) ||
      ("code" in error && error.code === "UNAUTHORIZED"))
  );
}

export function errorMessage(error: unknown): string {
  if (isUnreachableError(error))
    return "サーバーに接続できません。再試行してください。";
  return error instanceof Error
    ? error.message
    : "処理を完了できませんでした。再試行してください。";
}
