import { beforeEach, expect, it, vi } from "vitest";
import type { WidgetRead } from "../apps/native/src/lib/widgets-data";

const fake = vi.hoisted(() => ({
  native: true,
  setSnapshot: vi.fn<(_json: string) => Promise<void>>(),
  requestPinWidget: vi.fn<(_slot: number) => Promise<boolean>>(),
  setSession: vi.fn<(_json: string) => Promise<void>>(),
  cookie: "session=test-only",
}));

vi.mock("expo", () => ({
  requireOptionalNativeModule: () => (fake.native ? fake : null),
}));
vi.mock("../apps/native/src/lib/auth", () => ({
  API_ORIGIN: "https://taskroom.crelo1119.workers.dev",
  authClient: { getCookie: async () => fake.cookie },
}));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async () => null,
  setItemAsync: async () => undefined,
  deleteItemAsync: async () => undefined,
}));

beforeEach(() => {
  vi.resetModules();
  fake.native = true;
  fake.setSnapshot.mockReset().mockResolvedValue(undefined);
  fake.requestPinWidget.mockReset().mockResolvedValue(true);
  fake.setSession.mockReset().mockResolvedValue(undefined);
});

it("waits for the latest saved snapshot before asking the launcher to add that slot", async () => {
  const widgets = await import("../apps/native/src/lib/widgets.android");
  let release = () => {};
  fake.setSnapshot.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const published = widgets.publishWidgets({
    updatedAt: "2026-10-10T10:00:00Z",
    month: "2026-10",
    slots: [],
  } as WidgetRead);
  const pinned = widgets.requestAddWidget(3);
  await vi.waitFor(() => expect(fake.setSnapshot).toHaveBeenCalledOnce());
  expect(fake.requestPinWidget).not.toHaveBeenCalled();
  release();
  await published;
  await expect(pinned).resolves.toBe(true);
  expect(fake.requestPinWidget).toHaveBeenCalledWith(3);
  await widgets.clearWidgets();
  expect(
    JSON.parse(fake.setSnapshot.mock.calls.at(-1)?.[0] ?? "{}"),
  ).toMatchObject({ expiresAt: 0, slots: [] });
});

it("rejects invalid slots, reports native failures and preserves launcher support results", async () => {
  const widgets = await import("../apps/native/src/lib/widgets.android");
  for (const slot of [0, 5, 1.5, Number.NaN])
    await expect(widgets.requestAddWidget(slot)).rejects.toThrow("1〜4");
  expect(fake.requestPinWidget).not.toHaveBeenCalled();
  fake.requestPinWidget.mockResolvedValueOnce(false);
  await expect(widgets.requestAddWidget(2)).resolves.toBe(false);
  fake.requestPinWidget.mockRejectedValueOnce(
    new Error("Launcher unavailable"),
  );
  await expect(widgets.requestAddWidget(1)).rejects.toThrow(
    "Launcher unavailable",
  );
});

it("keeps Expo Go usable when the custom Android module is absent", async () => {
  fake.native = false;
  const widgets = await import("../apps/native/src/lib/widgets.android");
  await expect(widgets.clearWidgets()).resolves.toBeUndefined();
  await expect(widgets.requestAddWidget(4)).resolves.toBe(false);
});

it("publishes an encrypted native-session handoff before the snapshot and revokes it on clear", async () => {
  const widgets = await import("../apps/native/src/lib/widgets.android");
  await widgets.publishUserWidgets("user-a", {
    updatedAt: new Date().toISOString(),
    month: "2026-10",
    slots: [],
  } as WidgetRead);
  const calls = fake.setSession.mock.calls;
  expect(calls[0][0]).toBe("");
  expect(JSON.parse(calls[1][0])).toMatchObject({
    userId: "user-a",
    cookie: "session=test-only",
    origin: "https://taskroom.crelo1119.workers.dev",
  });
  const snapshotCall = fake.setSnapshot.mock.invocationCallOrder.at(-1) ?? 0;
  expect(fake.setSession.mock.invocationCallOrder.at(-1)).toBeLessThan(
    snapshotCall,
  );
  await widgets.clearUserWidgets();
  expect(fake.setSession.mock.calls.at(-1)?.[0]).toBe("");
});
