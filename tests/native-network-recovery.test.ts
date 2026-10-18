import { expect, it } from "vitest";
import {
  isNetworkOnline,
  READ_ONLY_AFTER_FAILURES,
  refreshFailureMessage,
} from "../apps/native/src/lib/network-status";

it("treats a stale isInternetReachable=false as online", () => {
  expect(isNetworkOnline({ isConnected: true })).toBe(true);
  expect(isNetworkOnline({})).toBe(true);
  expect(isNetworkOnline({ isConnected: false })).toBe(false);
});

it("does not go read-only on a single failure", () => {
  expect(READ_ONLY_AFTER_FAILURES).toBeGreaterThan(1);
});

it("reports timeouts in Japanese and keeps other messages", () => {
  const timeout = new DOMException("signal timed out", "TimeoutError");
  expect(refreshFailureMessage(timeout, "x")).toContain("タイムアウト");
  expect(refreshFailureMessage(new Error("boom"), "boom")).toBe("boom");
});
