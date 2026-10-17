import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  CACHE_TTL,
  DEFAULT_LAYOUT,
  type Snapshot,
} from "../packages/shared/src/index";

const storage = vi.hoisted(() => ({
  records: new Map<string, unknown>(),
  pause: undefined as undefined | (() => Promise<void>),
}));
vi.mock("idb-keyval", () => ({
  get: async (key: string) => storage.records.get(key),
  keys: async () => [...storage.records.keys()],
  del: async (key: string) => {
    storage.records.delete(key);
  },
  set: async (key: string, value: unknown) => {
    await storage.pause?.();
    storage.records.set(key, value);
  },
}));

import {
  cacheGeneration,
  clearCache,
  loadCache,
  saveCache,
} from "../apps/web/src/lib/cache";

function snapshot(id = "alice"): Snapshot {
  return {
    user: { id, name: id, email: `${id}@example.test`, image: null },
    workspace: null,
    projects: [],
    tasks: [],
    messages: [],
    attachments: [],
    notifications: [],
    people: [
      {
        id: "other",
        name: "Other",
        email: "private@example.test",
        image: null,
        projectId: "p",
        role: "member",
      },
    ],
    layout: DEFAULT_LAYOUT,
    layoutVersion: 0,
    serverTime: new Date().toISOString(),
    local: false,
    truncated: false,
  };
}
beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
  vi.stubGlobal("navigator", {});
  storage.records.clear();
  storage.pause = undefined;
});
afterEach(() => vi.unstubAllGlobals());

it("normalizes a previous UI's cached progress card without changing custom visibility/order", async () => {
  const old = snapshot();
  old.layout = { ...old.layout, summaryCards: ["overdue", "progress", "all"] };
  await saveCache(old);
  expect((await loadCache())?.layout.summaryCards).toEqual([
    "overdue",
    "todo",
    "in_progress",
    "all",
  ]);
  old.layout.summaryCards = ["today"];
  await saveCache(old);
  expect((await loadCache())?.layout.summaryCards).toEqual(["today"]);
});

it("expires offline records at 24 hours and removes the previous user's records", async () => {
  await saveCache(snapshot());
  expect((await loadCache())?.people[0].email).toBe("");
  await saveCache(snapshot("bob"));
  expect(storage.records.has("taskroom:alice")).toBe(false);
  expect((await loadCache())?.user.id).toBe("bob");
  const expired = snapshot("bob");
  expired.serverTime = new Date(Date.now() - CACHE_TTL).toISOString();
  await saveCache(expired);
  expect(await loadCache()).toBeNull();
  expect(storage.records.size).toBe(0);
});

it("does not restore data when logout overlaps an IndexedDB write", async () => {
  let started!: () => void, resume!: () => void;
  const writing = new Promise<void>((resolve) => {
    started = resolve;
  });
  const release = new Promise<void>((resolve) => {
    resume = resolve;
  });
  storage.pause = () => {
    started();
    return release;
  };
  const saving = saveCache(snapshot());
  await writing;
  const clearing = clearCache();
  resume();
  await Promise.all([saving, clearing]);
  expect(await loadCache()).toBeNull();
  expect(storage.records.size).toBe(0);
  expect(localStorage.getItem("taskroom-active-user")).toBeNull();
});

it("rejects a response that started before logout even if it arrives afterwards", async () => {
  const generation = cacheGeneration();
  await clearCache();
  await saveCache(snapshot(), generation);
  expect(storage.records.size).toBe(0);
  expect(await loadCache()).toBeNull();
});

it("erases cached data and rejects stale writes when the generation write exceeds storage quota", async () => {
  await saveCache(snapshot());
  const generation = cacheGeneration();
  const writing = vi.spyOn(localStorage, "setItem").mockImplementation(() => {
    throw new Error("QuotaExceededError");
  });
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    await clearCache();
    await saveCache(snapshot(), generation);
    expect(storage.records.size).toBe(0);
    expect(await loadCache()).toBeNull();
    expect(localStorage.getItem("taskroom-active-user")).toBeNull();
    expect(warning).toHaveBeenCalledExactlyOnceWith(
      "cache_generation_unavailable",
    );
  } finally {
    writing.mockRestore();
    warning.mockRestore();
  }
});
