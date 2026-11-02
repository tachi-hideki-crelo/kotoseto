import { expect, it } from "vitest";
import { errorMessage } from "../apps/web/src/lib/api";

it("shows an unreachable server in Japanese, not the browser's raw text", () => {
  const unreachable =
    "通信できませんでした。接続を確かめて、もう一度お試しください。";
  for (const raw of [
    "Failed to fetch",
    "Load failed",
    "NetworkError when attempting to fetch resource.",
  ])
    expect(errorMessage(new TypeError(raw))).toBe(unreachable);
});

it("keeps every other message as it is", () => {
  expect(errorMessage(new Error("通報の上限に達しました。"))).toBe(
    "通報の上限に達しました。",
  );
  expect(errorMessage(new TypeError("x is not a function"))).toBe(
    "x is not a function",
  );
  expect(errorMessage("boom")).toBe("処理に失敗しました。再試行してください。");
});
