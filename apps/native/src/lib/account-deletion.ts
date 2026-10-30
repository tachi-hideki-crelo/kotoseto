import { ORPCError } from "@orpc/client";

// A rejected request means the server answered. Anything else (no response,
// a gateway error, or a 401 after the session may have been removed) leaves
// it unknown whether the account was deleted.
export function deletionOutcomeUnknown(error: unknown) {
  return (
    !(error instanceof ORPCError) ||
    error.status >= 500 ||
    error.code === "UNAUTHORIZED"
  );
}
