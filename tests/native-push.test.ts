import { beforeEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => {
  const store = new Map<string, string>();
  const devices = new Set<string>();
  return {
    store,
    devices,
    write: vi.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
    token: vi.fn(
      async (): Promise<{ data: string }> => ({
        data: "ExpoPushToken[test-device-1234567890]",
      }),
    ),
    register: vi.fn(async (input: { installationId: string }) => {
      devices.add(input.installationId);
    }),
    unregister: vi.fn(async (input: { installationId: string }) => {
      devices.delete(input.installationId);
    }),
    permissions: vi.fn(async () => ({ granted: true })),
    requestPermissions: vi.fn(async () => ({ granted: true })),
  };
});

vi.mock("expo-constants", () => ({
  default: { easConfig: { projectId: "test-project" } },
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => "test-installation" }));
vi.mock("expo-notifications", () => ({
  AndroidImportance: { DEFAULT: 3 },
  setNotificationHandler: () => undefined,
  getPermissionsAsync: fake.permissions,
  requestPermissionsAsync: fake.requestPermissions,
  setNotificationChannelAsync: async () => undefined,
  getExpoPushTokenAsync: fake.token,
}));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async (key: string) => fake.store.get(key) ?? null,
  setItemAsync: fake.write,
  deleteItemAsync: async (key: string) => {
    fake.store.delete(key);
  },
}));
vi.mock("react-native", () => ({ Platform: { OS: "android" } }));
vi.mock("../apps/native/src/lib/api", () => ({
  api: { push: { register: fake.register, unregister: fake.unregister } },
}));

beforeEach(() => {
  fake.store.clear();
  fake.devices.clear();
  fake.write.mockReset().mockImplementation(async (key, value) => {
    fake.store.set(key, value);
  });
  fake.token.mockReset().mockResolvedValue({
    data: "ExpoPushToken[test-device-1234567890]",
  });
  fake.register.mockClear();
  fake.unregister.mockClear();
  fake.permissions.mockReset().mockResolvedValue({ granted: true });
  fake.requestPermissions.mockReset().mockResolvedValue({ granted: true });
});

it("waits for the OS permission decision before starting the notification service deadline", async () => {
  const { enablePush, disablePush, isPushEnabled } = await import(
    "../apps/native/src/lib/push"
  );
  let release = () => {};
  fake.permissions.mockResolvedValueOnce({ granted: false });
  fake.requestPermissions.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = () => resolve({ granted: true });
      }),
  );
  vi.useFakeTimers();
  let settled = false;
  const enabling = enablePush("user-1").then(
    () => {
      settled = true;
    },
    (cause: unknown) => {
      settled = true;
      return cause;
    },
  );
  try {
    await vi.waitFor(() => expect(fake.requestPermissions).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(20_000);
    expect(settled).toBe(false);
    expect(fake.register).not.toHaveBeenCalled();
    release();
    expect(await enabling).toBeUndefined();
    expect(await isPushEnabled("user-1")).toBe(true);
  } finally {
    release();
    await enabling;
    await disablePush();
    vi.useRealTimers();
  }
});

it("bounds enable/disable waits while ordering the eventual registration and unregistration", async () => {
  const { enablePush, disablePush, isPushEnabled } = await import(
    "../apps/native/src/lib/push"
  );
  let release = () => {};
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  fake.register.mockImplementationOnce(async (input) => {
    await waiting;
    fake.devices.add(input.installationId);
  });
  let releaseUnregister = () => {};
  const unregisterWaiting = new Promise<void>((resolve) => {
    releaseUnregister = resolve;
  });
  fake.unregister.mockImplementationOnce(async (input) => {
    await unregisterWaiting;
    fake.devices.delete(input.installationId);
  });
  vi.useFakeTimers();
  const enabling = enablePush("user-1").catch((cause: unknown) => cause);
  let disabling: Promise<unknown> | undefined;
  let disableResult: unknown;
  try {
    await vi.waitFor(() => expect(fake.register).toHaveBeenCalled());
    await vi.advanceTimersByTimeAsync(10_001);
    expect(await enabling).toBeInstanceOf(Error);
    expect(await isPushEnabled("user-1")).toBe(true);
    disabling = disablePush().catch((cause: unknown) => {
      disableResult = cause;
      return cause;
    });
    await Promise.resolve();
    expect(fake.unregister).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(10_001);
    expect(disableResult).toBeInstanceOf(Error);
    expect(await isPushEnabled("user-1")).toBe(true);
    expect(fake.unregister).not.toHaveBeenCalled();
    release();
    await vi.waitFor(() => expect(fake.unregister).toHaveBeenCalledTimes(1));
    expect(fake.devices.size).toBe(1);
    expect(await isPushEnabled("user-1")).toBe(true);
    releaseUnregister();
    await vi.waitFor(async () => {
      expect(await isPushEnabled("user-1")).toBe(false);
    });
    expect(await isPushEnabled("user-1")).toBe(false);
    expect(fake.devices.size).toBe(0);
  } finally {
    release();
    releaseUnregister();
    await enabling;
    await disabling;
    vi.useRealTimers();
  }
});

it("does not restore notification intent when logout races a SecureStore write", async () => {
  const { enablePush, disablePush, isPushEnabled } = await import(
    "../apps/native/src/lib/push"
  );
  let release = () => {};
  let writing = false;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  fake.write.mockImplementation(async (key, value) => {
    if (key === "kotoseto.push.enabled") {
      writing = true;
      await waiting;
    }
    fake.store.set(key, value);
  });
  const enabling = enablePush("user-1");
  try {
    await vi.waitFor(() => expect(writing).toBe(true));
    await disablePush(true);
    release();
    await enabling;
    expect(await isPushEnabled("user-1")).toBe(false);
    await vi.waitFor(() => expect(fake.devices.size).toBe(0));
  } finally {
    release();
    await enabling;
  }
});

it("disabling push waits for a pending foreground registration", async () => {
  const { disablePush, enablePush, isPushEnabled, syncPush } = await import(
    "../apps/native/src/lib/push"
  );
  await enablePush("user-1");
  expect(fake.devices.has("test-installation")).toBe(true);

  let releaseToken: ((value: { data: string }) => void) | undefined;
  fake.token.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        releaseToken = resolve;
      }),
  );
  const foreground = syncPush("user-1");
  await vi.waitFor(() => expect(releaseToken).toBeTypeOf("function"));
  const disable = disablePush();
  releaseToken?.({ data: "ExpoPushToken[test-device-1234567890]" });
  await Promise.all([foreground, disable]);

  expect(await isPushEnabled("user-1")).toBe(false);
  expect(fake.devices.has("test-installation")).toBe(false);
  expect(fake.register).toHaveBeenCalledTimes(2);
  expect(fake.unregister).toHaveBeenCalledTimes(1);
});

it("logout clears local push state without waiting for a pending token request", async () => {
  const { disablePush, enablePush, isPushEnabled, syncPush } = await import(
    "../apps/native/src/lib/push"
  );
  await enablePush("user-1");
  let releaseToken: ((value: { data: string }) => void) | undefined;
  fake.token.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        releaseToken = resolve;
      }),
  );
  const pending = syncPush("user-1");
  await vi.waitFor(() => expect(releaseToken).toBeTypeOf("function"));
  const logout = disablePush(true);
  expect(
    await Promise.race([
      logout.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 200)),
    ]),
  ).toBe(true);
  expect(await isPushEnabled("user-1")).toBe(false);
  expect(fake.store.has("kotoseto.push.installation")).toBe(false);
  releaseToken?.({ data: "ExpoPushToken[test-device-1234567890]" });
  await pending;
  await vi.waitFor(() => expect(fake.devices.size).toBe(0));
  expect(fake.register).toHaveBeenCalledTimes(1);
});
