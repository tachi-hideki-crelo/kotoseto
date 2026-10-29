import { expect, it, vi } from "vitest";

vi.mock("../apps/native/src/lib/auth", () => ({
  API_ORIGIN: "http://127.0.0.1:8787",
  authClient: { getCookie: async () => null },
}));

const { errorMessage } = await import("../apps/native/src/lib/api");

it("shows every screen's unreachable-server error in Japanese, not the raw fetch text", () => {
  const raw = new Error(
    "fetch failed: UnexpectedException: Could not connect to the server. (at ExpoModulesCore/Promise.swift:56)",
  );
  expect(errorMessage(raw)).toBe(
    "サーバーに接続できません。再試行してください。",
  );
  expect(errorMessage(new TypeError("Network request failed"))).toBe(
    "サーバーに接続できません。再試行してください。",
  );
  expect(errorMessage(new Error("タイトルを入力してください"))).toBe(
    "タイトルを入力してください",
  );
});
