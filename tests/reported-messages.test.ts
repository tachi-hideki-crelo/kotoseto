import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isReportedMessage,
  messageFoldLabel,
  rememberReportedMessage,
} from "../apps/web/src/lib/reported-messages";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

describe("reported messages", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("remembers a reported message per user", () => {
    vi.stubGlobal("localStorage", memoryStorage());
    rememberReportedMessage("u-a", "m1");
    expect(isReportedMessage("u-a", "m1")).toBe(true);
    expect(isReportedMessage("u-a", "m2")).toBe(false);
    expect(isReportedMessage("u-b", "m1")).toBe(false);
  });

  it("keeps the newest 500", () => {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    for (let i = 0; i < 505; i++) rememberReportedMessage("u-many", `m${i}`);
    expect(isReportedMessage("u-many", "m0")).toBe(false);
    expect(isReportedMessage("u-many", "m4")).toBe(false);
    expect(isReportedMessage("u-many", "m5")).toBe(true);
    expect(isReportedMessage("u-many", "m504")).toBe(true);
    const [stored] = [...storage.map.values()];
    expect(JSON.parse(stored)).toHaveLength(500);
  });

  it("reads back what an earlier page load stored", async () => {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    rememberReportedMessage("u-reload", "m1");
    vi.resetModules();
    const fresh = await import("../apps/web/src/lib/reported-messages");
    expect(fresh.isReportedMessage("u-reload", "m1")).toBe(true);
  });

  it("ignores a corrupted stored value", async () => {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    rememberReportedMessage("u-bad", "m1");
    for (const key of storage.map.keys()) storage.map.set(key, "{not json");
    vi.resetModules();
    const fresh = await import("../apps/web/src/lib/reported-messages");
    expect(fresh.isReportedMessage("u-bad", "m1")).toBe(false);
    fresh.rememberReportedMessage("u-bad", "m2");
    expect(fresh.isReportedMessage("u-bad", "m2")).toBe(true);
  });

  it("keeps working in memory when localStorage throws", () => {
    const fail = () => {
      throw new Error("blocked");
    };
    vi.stubGlobal("localStorage", { getItem: fail, setItem: fail });
    rememberReportedMessage("u-throw", "m1");
    expect(isReportedMessage("u-throw", "m1")).toBe(true);
    expect(isReportedMessage("u-throw", "m2")).toBe(false);
  });

  it("keeps what another tab stored after this tab first read", () => {
    const storage = memoryStorage();
    vi.stubGlobal("localStorage", storage);
    rememberReportedMessage("u-tabs", "m1");
    const key = [...storage.map.keys()][0];
    // Another tab stores its own report after this tab's first read.
    storage.map.set(key, JSON.stringify(["m1", "other-tab"]));
    rememberReportedMessage("u-tabs", "m2");
    expect(JSON.parse(storage.map.get(key) ?? "[]")).toEqual([
      "m1",
      "other-tab",
      "m2",
    ]);
    expect(isReportedMessage("u-tabs", "other-tab")).toBe(true);
  });

  it("labels a fold", () => {
    const base = {
      own: false,
      deleted: false,
      blocked: false,
      reported: false,
    };
    expect(messageFoldLabel({ ...base, blocked: true, reported: true })).toBe(
      "ブロック中のユーザーの投稿",
    );
    expect(messageFoldLabel({ ...base, reported: true })).toBe("通報した投稿");
    expect(messageFoldLabel({ ...base, blocked: true, own: true })).toBeNull();
    expect(
      messageFoldLabel({ ...base, blocked: true, deleted: true }),
    ).toBeNull();
    expect(messageFoldLabel(base)).toBeNull();
  });
});
