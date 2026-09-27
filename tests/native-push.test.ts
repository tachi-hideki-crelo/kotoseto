import { beforeEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => {
  const store = new Map<string, string>();
  const devices = new Set<string>();
  return {
    store,
    devices,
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
  };
});

vi.mock("expo-constants", () => ({
  default: { easConfig: { projectId: "test-project" } },
}));
vi.mock("expo-crypto", () => ({ randomUUID: () => "test-installation" }));
vi.mock("expo-notifications", () => ({
  AndroidImportance: { DEFAULT: 3 },
  setNotificationHandler: () => undefined,
  getPermissionsAsync: async () => ({ granted: true }),
  requestPermissionsAsync: async () => ({ granted: true }),
  setNotificationChannelAsync: async () => undefined,
  getExpoPushTokenAsync: fake.token,
}));
vi.mock("expo-secure-store", () => ({
  getItemAsync: async (key: string) => fake.store.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => {
    fake.store.set(key, value);
  },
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
  fake.token.mockReset().mockResolvedValue({
    data: "ExpoPushToken[test-device-1234567890]",
  });
  fake.register.mockClear();
  fake.unregister.mockClear();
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
