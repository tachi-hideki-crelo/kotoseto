import { messageFoldLabel } from "@taskroom/shared";
import { beforeEach, describe, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => ({
  getItemSync: vi.fn<(key: string) => string | null>(),
  setItemSync: vi.fn<(key: string, value: string) => void>(),
  removeItemSync: vi.fn<(key: string) => void>(),
}));
vi.mock("expo-sqlite/kv-store", () => ({ default: storage }));

async function load() {
  vi.resetModules();
  return import("../apps/native/src/lib/reported-messages");
}

describe("native reported messages", () => {
  beforeEach(() => {
    const map = new Map<string, string>();
    storage.getItemSync
      .mockReset()
      .mockImplementation((k) => map.get(k) ?? null);
    storage.setItemSync.mockReset().mockImplementation((k, v) => {
      map.set(k, v);
    });
    storage.removeItemSync.mockReset().mockImplementation((k) => {
      map.delete(k);
    });
  });

  it("keeps the newest 500 per user", async () => {
    const { rememberReportedMessage, reportedMessageIds } = await load();
    for (let i = 0; i < 501; i++) rememberReportedMessage("u1", `m${i}`);
    const ids = reportedMessageIds("u1");
    expect(ids).toHaveLength(500);
    expect(ids).not.toContain("m0");
    expect(ids).toContain("m500");
    expect(reportedMessageIds("u2")).toEqual([]);
  });

  it("stores under a per-user key and survives a fresh load", async () => {
    const first = await load();
    first.rememberReportedMessage("u1", "m1");
    expect(storage.setItemSync).toHaveBeenLastCalledWith(
      "kotoseto.reported-messages.u1",
      JSON.stringify(["m1"]),
    );
    const second = await load();
    expect(second.reportedMessageIds("u1")).toEqual(["m1"]);
  });

  it("returns the same array while the content is unchanged", async () => {
    const { rememberReportedMessage, reportedMessageIds } = await load();
    rememberReportedMessage("u1", "m1");
    const before = reportedMessageIds("u1");
    expect(reportedMessageIds("u1")).toBe(before);
    rememberReportedMessage("u1", "m2");
    expect(reportedMessageIds("u1")).not.toBe(before);
  });

  it("still remembers in memory when storage throws", async () => {
    const { rememberReportedMessage, reportedMessageIds } = await load();
    storage.setItemSync.mockImplementation(() => {
      throw new Error("full");
    });
    rememberReportedMessage("u1", "m1");
    expect(reportedMessageIds("u1")).toContain("m1");
  });

  it("starts empty on a corrupted value", async () => {
    storage.getItemSync.mockReturnValue("{not json");
    const { reportedMessageIds } = await load();
    expect(reportedMessageIds("u1")).toEqual([]);
  });

  it("starts empty when reading storage throws", async () => {
    storage.getItemSync.mockImplementation(() => {
      throw new Error("unavailable");
    });
    const { reportedMessageIds } = await load();
    expect(reportedMessageIds("u1")).toEqual([]);
  });

  it("forgets everything for the user on clear", async () => {
    const {
      clearReportedMessages,
      rememberReportedMessage,
      reportedMessageIds,
    } = await load();
    rememberReportedMessage("u1", "m1");
    rememberReportedMessage("u2", "m2");
    clearReportedMessages("u1");
    expect(reportedMessageIds("u1")).toEqual([]);
    expect(reportedMessageIds("u2")).toEqual(["m2"]);
    expect(storage.removeItemSync).toHaveBeenCalledWith(
      "kotoseto.reported-messages.u1",
    );
  });

  it("clears memory and does not throw when storage removal fails", async () => {
    const {
      clearReportedMessages,
      rememberReportedMessage,
      reportedMessageIds,
    } = await load();
    rememberReportedMessage("u1", "m1");
    storage.removeItemSync.mockImplementation(() => {
      throw new Error("locked");
    });
    expect(() => clearReportedMessages("u1")).not.toThrow();
    expect(reportedMessageIds("u1")).toEqual([]);
  });
});

describe("messageFoldLabel", () => {
  it("folds blocked first and never folds own or deleted posts", () => {
    const base = { own: false, deleted: false, blocked: true, reported: true };
    expect(messageFoldLabel(base)).toBe("ブロック中のユーザーの投稿");
    expect(messageFoldLabel({ ...base, blocked: false })).toBe("通報した投稿");
    expect(messageFoldLabel({ ...base, own: true })).toBeNull();
    expect(messageFoldLabel({ ...base, deleted: true })).toBeNull();
    expect(
      messageFoldLabel({ ...base, blocked: false, reported: false }),
    ).toBeNull();
  });
});
