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

it("erases content a week after the last sync when the widget has no key", async () => {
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
  vi.setSystemTime(new Date("2026-10-17T09:59:59Z"));
  await session.reconcile("user-a", false);
  expect(cleared).toBe(0);
  vi.setSystemTime(new Date("2026-10-17T10:00:00Z"));
  await session.reconcile("user-a", false);
  expect(cleared).toBe(1);
});

it("leaves a widget with its own key alone, except for another user or a sign out", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-10-10T10:00:00Z"));
  let cleared = 0;
  let key = true;
  let fails = false;
  const session = createWidgetSession(
    async () => undefined,
    async () => {
      cleared++;
    },
    async () => {
      if (fails) throw new Error("no context");
      return key;
    },
  );
  const publish = async () => {
    await session.publish("user-a", {} as WidgetRead);
    cleared = 0;
  };
  await publish();
  // The login ran out, and the app is opened again two months later.
  await session.loseLogin();
  await session.reconcile(null, true);
  vi.setSystemTime(new Date("2026-12-10T10:00:00Z"));
  await session.reconcile(null, true);
  await session.reconcile("user-a", true);
  expect(cleared).toBe(0);
  await session.reconcile("user-b", true);
  expect(cleared).toBe(1);

  await publish();
  await session.clear();
  expect(cleared).toBe(1);

  // No key, or one the server has refused meanwhile.
  await publish();
  key = false;
  await session.loseLogin();
  expect(cleared).toBe(1);
  expect(storage.size).toBe(0);

  // The device cannot even say whether it has one.
  await publish();
  fails = true;
  await session.loseLogin();
  expect(cleared).toBe(1);
  await publish();
  await session.reconcile(null, true);
  expect(cleared).toBe(1);
});
