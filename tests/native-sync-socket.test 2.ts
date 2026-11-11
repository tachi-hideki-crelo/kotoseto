import { describe, expect, it } from "vitest";
import {
  reconnectDelayMs,
  shouldRefreshOnMessage,
  syncScopes,
  syncSocketUrl,
} from "../apps/native/src/lib/sync-socket";

describe("native sync socket", () => {
  it("builds wss URLs for the account and for each project", () => {
    expect(syncSocketUrl("https://example.workers.dev", "")).toBe(
      "wss://example.workers.dev/api/sync",
    );
    expect(syncSocketUrl("https://example.workers.dev", "p1")).toBe(
      "wss://example.workers.dev/api/sync?projectId=p1",
    );
    expect(syncSocketUrl("http://localhost:8787", "")).toBe(
      "ws://localhost:8787/api/sync",
    );
  });
  it("subscribes to the account scope plus unique projects", () => {
    expect(syncScopes([])).toEqual([""]);
    expect(syncScopes(["a", "b", "a"])).toEqual(["", "a", "b"]);
  });
  it("refreshes only for change and access-revoked messages", () => {
    expect(shouldRefreshOnMessage('{"type":"changed","projectId":"p"}')).toBe(
      true,
    );
    expect(shouldRefreshOnMessage('{"type":"access-revoked"}')).toBe(true);
    expect(shouldRefreshOnMessage("pong")).toBe(false);
    expect(shouldRefreshOnMessage("not json")).toBe(false);
    expect(shouldRefreshOnMessage('{"type":"other"}')).toBe(false);
    expect(shouldRefreshOnMessage(new ArrayBuffer(1))).toBe(false);
  });
  it("backs off reconnects up to a cap", () => {
    const none = () => 0;
    expect(reconnectDelayMs(0, none)).toBe(3_000);
    expect(reconnectDelayMs(1, none)).toBe(6_000);
    expect(reconnectDelayMs(10, none)).toBe(30_000);
    expect(reconnectDelayMs(10, () => 1)).toBe(32_000);
  });
});
