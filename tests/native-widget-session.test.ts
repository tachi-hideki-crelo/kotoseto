import { afterEach, beforeEach, expect, it, vi } from "vitest";

const storage = vi.hoisted(() => new Map<string, string>());
vi.mock("expo-secure-store", () => ({
  getItemAsync: async (key: string) => storage.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => {
    storage.set(key, value);
  },
  deleteItemAsync: async (key: string) => {
    storage.delete(key);
  },
}));

import { createWidgetSession } from "../apps/native/src/lib/widget-session";
import type { WidgetRead } from "../apps/native/src/lib/widgets-data";

beforeEach(() => storage.clear());
afterEach(() => vi.useRealTimers());

it("retains a current user's widget when the app starts offline", async () => {
  let cleared = 0;
  const session = createWidgetSession(
    async () => undefined,
    async () => {
      cleared++;
    },
  );
  await session.publish("user-a", {} as WidgetRead);
  cleared = 0;
  await session.reconcile("user-a", false);
  await session.reconcile(null, false);
  expect(cleared).toBe(0);
  await session.reconcile("user-b", false);
  expect(cleared).toBe(1);
  expect(storage.size).toBe(0);
});

it("clears expired widgets and confirmed signed-out sessions", async () => {
  let cleared = 0;
  const session = createWidgetSession(
    async () => undefined,
    async () => {
      cleared++;
    },
  );
  await session.publish("user-a", {} as WidgetRead);
  cleared = 0;
  await session.reconcile(null, true);
  expect(cleared).toBe(1);

  await session.publish("user-a", {} as WidgetRead);
  cleared = 0;
  const key = "kotoseto.widget.owner";
  storage.set(
    key,
    JSON.stringify({ userId: "user-a", expiresAt: Date.now() - 1 }),
  );
  await session.reconcile("user-a", false);
  expect(cleared).toBe(1);
});

it("keeps content the Android widget renewed on its last day of login, then clears it", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-10T10:00:00Z"));
  let cleared = 0;
  const session = createWidgetSession(
    async () => undefined,
    async () => {
      cleared++;
    },
  );
  await session.publish("user-a", {} as WidgetRead);
  cleared = 0;
  // Renewed 23 hours after the sync, so it is valid until 10-18 09:00.
  vi.setSystemTime(new Date("2026-10-18T08:59:59Z"));
  await session.reconcile("user-a", false);
  expect(cleared).toBe(0);
  vi.setSystemTime(new Date("2026-10-18T10:00:00Z"));
  await session.reconcile("user-a", false);
  expect(cleared).toBe(1);
});
