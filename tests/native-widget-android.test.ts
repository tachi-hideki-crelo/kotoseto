import { beforeEach, expect, it, vi } from "vitest";
import type { WidgetRead } from "../apps/native/src/lib/widgets-data";

const fake = vi.hoisted(() => ({
  native: true,
  setSnapshot: vi.fn<(_json: string) => Promise<void>>(),
  requestPinWidget: vi.fn<(_slot: number) => Promise<boolean>>(),
  setSession: vi.fn<(_json: string) => Promise<void>>(),
  sessionStatus: vi.fn<() => Promise<string | null>>(),
  checkSession: vi.fn<() => Promise<boolean>>(),
  setKeyRenewal: vi.fn<(_active: boolean) => void>(),
}));
const issueKey = vi.hoisted(() => vi.fn());
const storage = vi.hoisted(() => new Map<string, string>());

vi.mock("expo", () => ({
  requireOptionalNativeModule: () => (fake.native ? fake : null),
}));
vi.mock("../apps/native/src/lib/auth", () => ({
  API_ORIGIN: "https://taskroom.crelo1119.workers.dev",
}));
vi.mock("../apps/native/src/lib/api", () => ({
  api: { widgets: { issueKey } },
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async (key: string) => storage.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => {
    storage.set(key, value);
  },
  deleteItemAsync: async (key: string) => {
    storage.delete(key);
  },
}));

beforeEach(() => {
  vi.resetModules();
  fake.native = true;
  fake.setSnapshot.mockReset().mockResolvedValue(undefined);
  fake.requestPinWidget.mockReset().mockResolvedValue(true);
  fake.setSession.mockReset().mockResolvedValue(undefined);
  fake.sessionStatus.mockReset().mockResolvedValue(null);
  fake.checkSession.mockReset().mockResolvedValue(false);
  fake.setKeyRenewal.mockReset();
  issueKey.mockReset().mockResolvedValue({
    key: "kwk_test",
    expiresAt: 9e15,
    userId: "user-a",
  });
  storage.clear();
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

const read = {
  updatedAt: "2026-10-10T10:00:00Z",
  month: "2026-10",
  slots: [],
} as unknown as WidgetRead;
const stored = () =>
  fake.setSession.mock.calls.map(([json]) => (json ? JSON.parse(json) : null));

it("says whose content it is before publishing it, and forgets both on clear", async () => {
  const widgets = await import("../apps/native/src/lib/widgets.android");
  await widgets.publishUserWidgets("user-a", read);
  // The app's own login never reaches the widget.
  expect(stored()).toEqual([
    null,
    { userId: "user-a", origin: "https://taskroom.crelo1119.workers.dev" },
  ]);
  const snapshotCall = fake.setSnapshot.mock.invocationCallOrder.at(-1) ?? 0;
  expect(fake.setSession.mock.invocationCallOrder.at(-1)).toBeLessThan(
    snapshotCall,
  );
  await widgets.clearUserWidgets();
  expect(fake.setSession.mock.calls.at(-1)?.[0]).toBe("");
});

it("asks for a key only without one, a day later, or after another login", async () => {
  const widgets = await import("../apps/native/src/lib/widgets.android");
  const status = (age: number, changes = {}) =>
    fake.sessionStatus.mockResolvedValue(
      JSON.stringify({
        userId: "user-a",
        loginId: "login-1",
        issuedAt: Date.now() - age,
        ...changes,
      }),
    );
  await widgets.renewWidgetKey("user-a", "login-1");
  expect(issueKey).toHaveBeenCalledOnce();
  expect(stored()).toEqual([
    {
      userId: "user-a",
      loginId: "login-1",
      origin: "https://taskroom.crelo1119.workers.dev",
      key: "kwk_test",
      issuedAt: expect.any(Number),
      expiresAt: 9e15,
    },
  ]);

  const hour = 3600_000;
  status(23 * hour);
  await widgets.renewWidgetKey("user-a", "login-1");
  expect(issueKey).toHaveBeenCalledOnce();
  status(24 * hour);
  await widgets.renewWidgetKey("user-a", "login-1");
  status(hour);
  await widgets.renewWidgetKey("user-a", "login-2");
  await widgets.renewWidgetKey("user-b", "login-1");
  // The clock was set back.
  status(-hour);
  await widgets.renewWidgetKey("user-a", "login-1");
  expect(issueKey).toHaveBeenCalledTimes(5);
  // One installation, so that each key replaces the last one on the server.
  const ids = issueKey.mock.calls.map(([input]) => input.installationId);
  expect(new Set(ids).size).toBe(1);
});

it("keeps the content when no key can be had", async () => {
  const widgets = await import("../apps/native/src/lib/widgets.android");
  issueKey.mockRejectedValueOnce(new Error("500"));
  await expect(
    widgets.renewWidgetKey("user-a", "login-1"),
  ).resolves.toBeUndefined();
  fake.setSession.mockRejectedValueOnce(new Error("key store"));
  await expect(
    widgets.renewWidgetKey("user-a", "login-1"),
  ).resolves.toBeUndefined();
  fake.setKeyRenewal.mockImplementation(() => {
    throw new Error("no context");
  });
  await expect(
    widgets.renewWidgetKey("user-a", "login-1"),
  ).resolves.toBeUndefined();
  // Nor does a failure keep the next one from its turn.
  fake.setKeyRenewal.mockReset();
  fake.setSession.mockClear();
  await widgets.renewWidgetKey("user-a", "login-1");
  expect(fake.setSession).toHaveBeenCalledOnce();
  expect(fake.setSnapshot).not.toHaveBeenCalled();
});

it("asks for one key at a time and says while the old one may be refused", async () => {
  const widgets = await import("../apps/native/src/lib/widgets.android");
  const answers: Array<() => void> = [];
  issueKey.mockImplementation(
    () =>
      new Promise((resolve) => {
        answers.push(() =>
          resolve({ key: "kwk_first", expiresAt: 9e15, userId: "user-a" }),
        );
      }),
  );
  fake.setSession.mockImplementation(async (json) => {
    fake.sessionStatus.mockResolvedValue(json);
  });
  const both = [
    widgets.renewWidgetKey("user-a", "login-1"),
    widgets.renewWidgetKey("user-a", "login-1"),
  ];
  await vi.waitFor(() => expect(issueKey).toHaveBeenCalledOnce());
  expect(fake.setKeyRenewal.mock.calls).toEqual([[true]]);
  answers[0]();
  await Promise.all(both);
  // The second found the first one's key.
  expect(issueKey).toHaveBeenCalledOnce();
  expect(fake.setSession).toHaveBeenCalledOnce();
  expect(fake.setKeyRenewal).toHaveBeenLastCalledWith(false);
});

it("does not store a key that arrives after signing out", async () => {
  const widgets = await import("../apps/native/src/lib/widgets.android");
  let answer = (_: unknown) => {};
  issueKey.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  );
  const renewed = widgets.renewWidgetKey("user-a", "login-1");
  await vi.waitFor(() => expect(issueKey).toHaveBeenCalledOnce());
  await widgets.clearUserWidgets();
  answer({ key: "kwk_late", expiresAt: 9e15, userId: "user-a" });
  await renewed;
  expect(stored()).toEqual([null]);
});

it("drops a renewal that was still waiting when the user signed out", async () => {
  const widgets = await import("../apps/native/src/lib/widgets.android");
  let answer = (_: unknown) => {};
  issueKey.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        answer = resolve;
      }),
  );
  const first = widgets.renewWidgetKey("user-a", "login-1");
  const waiting = widgets.renewWidgetKey("user-a", "login-1");
  await vi.waitFor(() => expect(issueKey).toHaveBeenCalledOnce());
  await widgets.clearUserWidgets();
  // Someone else signs in before the first answer arrives.
  const theirs = widgets.renewWidgetKey("user-b", "login-2");
  issueKey.mockResolvedValue({
    key: "kwk_b",
    expiresAt: 9e15,
    userId: "user-b",
  });
  answer({ key: "kwk_a", expiresAt: 9e15, userId: "user-a" });
  await Promise.all([first, waiting, theirs]);
  expect(issueKey).toHaveBeenCalledTimes(2);
  expect(stored()).toEqual([
    null,
    expect.objectContaining({ userId: "user-b", key: "kwk_b" }),
  ]);
});

it("never stores a key the server issued to another user", async () => {
  const widgets = await import("../apps/native/src/lib/widgets.android");
  issueKey.mockResolvedValue({
    key: "kwk_b",
    expiresAt: 9e15,
    userId: "user-b",
  });
  await widgets.renewWidgetKey("user-a", "login-1");
  expect(stored()).toEqual([]);
});

it("lets the key decide when only the login is lost", async () => {
  const widgets = await import("../apps/native/src/lib/widgets.android");
  await widgets.publishUserWidgets("user-a", read);
  fake.setSnapshot.mockClear();
  fake.checkSession.mockResolvedValue(true);
  await widgets.loseUserWidgetsLogin();
  expect(fake.setSnapshot).not.toHaveBeenCalled();
  fake.checkSession.mockResolvedValue(false);
  await widgets.loseUserWidgetsLogin();
  expect(
    JSON.parse(fake.setSnapshot.mock.calls.at(-1)?.[0] ?? "{}"),
  ).toMatchObject({ expiresAt: 0, slots: [] });
});
