import { expect, it } from "vitest";
import {
  isForegroundState,
  isNetworkOnline,
  isReadOnlyAfter,
  isTimeoutError,
  refreshFailureMessage,
  retryDelayMs,
  snapshotTimeoutMs,
} from "../apps/native/src/lib/refresh-policy";

it("treats a stale isInternetReachable=false as online", () => {
  expect(isNetworkOnline({ isConnected: true })).toBe(true);
  expect(isNetworkOnline({})).toBe(true);
  expect(isNetworkOnline({ isConnected: false })).toBe(false);
});

it("goes read-only only after consecutive failures", () => {
  expect(isReadOnlyAfter(0)).toBe(false);
  expect(isReadOnlyAfter(1)).toBe(false);
  expect(isReadOnlyAfter(2)).toBe(true);
  expect(isReadOnlyAfter(5)).toBe(true);
});

it("gives slow connections more time after each failure, with a cap", () => {
  expect(snapshotTimeoutMs(0)).toBe(30_000);
  expect(snapshotTimeoutMs(1)).toBeGreaterThan(snapshotTimeoutMs(0));
  expect(snapshotTimeoutMs(100)).toBe(90_000);
});

it("backs off retries exponentially up to a cap", () => {
  expect(retryDelayMs(0)).toBe(5_000);
  expect(retryDelayMs(1)).toBe(5_000);
  expect(retryDelayMs(2)).toBe(10_000);
  expect(retryDelayMs(3)).toBe(20_000);
  expect(retryDelayMs(4)).toBe(30_000);
  expect(retryDelayMs(100)).toBe(30_000);
});

it("recognises timeouts, including wrapped ones, and reports them in Japanese", () => {
  const timeout = new DOMException("signal timed out", "TimeoutError");
  const wrapped = new Error("wrapped", { cause: timeout });
  const circular: { cause?: unknown } = {};
  circular.cause = circular;
  expect(isTimeoutError(timeout)).toBe(true);
  expect(isTimeoutError(wrapped)).toBe(true);
  expect(isTimeoutError(circular)).toBe(false);
  expect(isTimeoutError("text")).toBe(false);
  expect(isTimeoutError(null)).toBe(false);
  expect(refreshFailureMessage(wrapped, "x")).toContain("タイムアウト");
  expect(refreshFailureMessage(new Error("boom"), "boom")).toBe("boom");
});

it("reports a server that cannot be reached in Japanese instead of the raw fetch error", () => {
  const message =
    "fetch failed: UnexpectedException: Could not connect to the server. (at ExpoModulesCore/Promise.swift:56)";
  const unreachable = new Error(message);
  const rnFetch = new TypeError("Network request failed");
  for (const cause of [
    unreachable,
    new Error("rpc", { cause: unreachable }),
    rnFetch,
  ])
    expect(refreshFailureMessage(cause, message)).toBe(
      "サーバーに接続できません。再試行しています",
    );
  expect(
    refreshFailureMessage(new Error("権限がありません"), "権限がありません"),
  ).toBe("権限がありません");
});

it("treats only the background state as unable to refresh", () => {
  expect(isForegroundState("active")).toBe(true);
  expect(isForegroundState("inactive")).toBe(true);
  expect(isForegroundState("unknown")).toBe(true);
  expect(isForegroundState(null)).toBe(true);
  expect(isForegroundState("background")).toBe(false);
});
