import { ORPCError, os } from "@orpc/server";
import { Effect } from "effect";
import type { Context } from "./context";

export const protectedProcedure = os
  .$context<Context>()
  .use(async ({ context, next }) => {
    if (!context.user)
      throw new ORPCError("UNAUTHORIZED", { message: "ログインしてください" });
    return next({ context });
  });

export function runService<A>(
  name: string,
  context: Context,
  action: () => Promise<A>,
): Promise<A> {
  return Effect.runPromise(
    Effect.tryPromise({ try: action, catch: (error) => error }).pipe(
      Effect.catchAll((error) => {
        if (error instanceof ORPCError) return Effect.fail(error);
        // Never include request data, cookies, SQL bindings, tokens, or raw errors.
        console.error(
          JSON.stringify({
            event: "service_failure",
            service: name,
            userId: context.user.id,
            type: error instanceof Error ? error.name : "UnknownError",
          }),
        );
        return Effect.fail(
          new ORPCError("INTERNAL_SERVER_ERROR", {
            message:
              "処理を完了できませんでした。時間をおいて再試行してください。",
          }),
        );
      }),
      Effect.either,
    ),
  ).then((result) => {
    if (result._tag === "Left") throw result.left;
    return result.right;
  });
}
