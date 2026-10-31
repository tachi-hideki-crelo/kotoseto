import { ORPCError } from "@orpc/client";
import { expect, it } from "vitest";
import {
  deletedButLocalDataKept,
  localCleanupFailed,
  loggedOutButLocalDataKept,
} from "../apps/native/src/lib/account-deletion";
import {
  clearStoredSession,
  resetStoredSession,
  sessionStorageKeys,
} from "../apps/native/src/lib/session-storage";
import {
  deletionOutcomeUnknown,
  deletionSignedOut,
} from "../packages/shared/src/account-deletion";

it("treats anything but a definite server rejection as an unknown outcome", () => {
  expect(deletionOutcomeUnknown(new TypeError("Network request failed"))).toBe(
    true,
  );
  expect(deletionOutcomeUnknown(new ORPCError("UNAUTHORIZED"))).toBe(true);
  expect(deletionOutcomeUnknown(new ORPCError("INTERNAL_SERVER_ERROR"))).toBe(
    true,
  );
  expect(deletionOutcomeUnknown(new ORPCError("BAD_GATEWAY"))).toBe(true);
  expect(deletionOutcomeUnknown(new ORPCError("FORBIDDEN"))).toBe(false);
  expect(deletionOutcomeUnknown(new ORPCError("BAD_REQUEST"))).toBe(false);
  expect(deletionOutcomeUnknown(new ORPCError("CONFLICT"))).toBe(false);
});

it("leaves like a deletion only when the session is gone", () => {
  expect(deletionSignedOut(new ORPCError("UNAUTHORIZED"))).toBe(true);
  expect(deletionSignedOut({ status: 401 })).toBe(true);
  expect(deletionSignedOut(new TypeError("Network request failed"))).toBe(
    false,
  );
  expect(deletionSignedOut(new ORPCError("INTERNAL_SERVER_ERROR"))).toBe(false);
  expect(deletionSignedOut(new ORPCError("CONFLICT"))).toBe(false);
  expect(deletionSignedOut(null)).toBe(false);
});

function memoryStorage(initial: Record<string, string>) {
  const items = new Map(Object.entries(initial));
  return {
    items,
    getItemAsync: async (key: string) => items.get(key) ?? null,
    setItemAsync: async (key: string, value: string) => {
      items.set(key, value);
    },
  };
}

it("resets the stored session cookie and cached session that sign-out left behind", async () => {
  expect(sessionStorageKeys("kotoseto")).toEqual([
    "kotoseto_cookie",
    "kotoseto_session_data",
  ]);
  const storage = memoryStorage({
    kotoseto_cookie: '{"better-auth.session_token":{"value":"x"}}',
    kotoseto_session_data: '{"user":{"id":"u"}}',
    other: "kept",
  });
  expect(await clearStoredSession(storage, "kotoseto")).toBe(true);
  expect(storage.items.get("kotoseto_cookie")).toBe("{}");
  expect(storage.items.get("kotoseto_session_data")).toBe("{}");
  expect(storage.items.get("other")).toBe("kept");
  // Nothing left to clear the second time.
  expect(await clearStoredSession(storage, "kotoseto")).toBe(false);
  expect(await clearStoredSession(memoryStorage({}), "kotoseto")).toBe(false);
});

it("reports a secure store failure instead of treating it as cleared", async () => {
  const broken = {
    getItemAsync: async () => {
      throw new Error("keychain unavailable");
    },
    setItemAsync: async () => undefined,
  };
  expect(await resetStoredSession(broken, "kotoseto")).toEqual({
    left: false,
    ok: false,
  });
  expect(
    await resetStoredSession(
      memoryStorage({ kotoseto_cookie: "x" }),
      "kotoseto",
    ),
  ).toEqual({ left: true, ok: true });
});

it("reports a failed local cleanup with the logout wording", () => {
  const ok = { status: "fulfilled", value: undefined } as const;
  const failed = { status: "rejected", reason: new Error("x") } as const;
  expect(localCleanupFailed([ok, ok])).toBe(false);
  expect(localCleanupFailed([ok, failed])).toBe(true);
  expect(loggedOutButLocalDataKept).toBe(
    "ログアウトしましたが、端末内のデータを削除できませんでした。アプリデータを削除してください。",
  );
  expect(deletedButLocalDataKept).toBe(
    "退会しましたが、端末内のデータを削除できませんでした。アプリデータを削除してください。",
  );
});
