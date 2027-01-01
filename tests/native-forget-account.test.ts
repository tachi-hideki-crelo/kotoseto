import type { Snapshot } from "@taskroom/shared";
import { beforeEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  index: 0,
  data: null as unknown,
  stored: new Map<string, string>(),
  signOut: vi.fn(),
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useCallback: (value: unknown) => value,
  useMemo: (create: () => unknown) => create(),
  useRef: <T>(value: T) => ({ current: value }),
  useEffect: () => {},
  // The provider's first state is the snapshot.
  useState: <T>(initial: T | (() => T)) => [
    fake.index++ === 0
      ? fake.data
      : typeof initial === "function"
        ? (initial as () => T)()
        : initial,
    () => {},
  ],
}));
vi.mock("react-native", () => ({
  AppState: { currentState: "active", addEventListener: vi.fn() },
  Platform: { OS: "android" },
}));
vi.mock("expo-notifications", () => ({
  useLastNotificationResponse: () => null,
  clearLastNotificationResponse: vi.fn(),
}));
vi.mock("expo-secure-store", () => ({}));
vi.mock("expo-router", () => ({ router: { push: vi.fn() } }));
vi.mock("expo-sqlite/kv-store", () => ({
  default: {
    getItemSync: (key: string) => fake.stored.get(key) ?? null,
    setItemSync: (key: string, value: string) => fake.stored.set(key, value),
    removeItemSync: (key: string) => fake.stored.delete(key),
  },
}));
vi.mock("../apps/native/src/lib/api", () => ({
  api: {},
  errorMessage: String,
  isUnauthorized: () => false,
}));
vi.mock("../apps/native/src/lib/auth", () => ({
  API_ORIGIN: "http://localhost",
  AUTH_STORAGE_PREFIX: "kotoseto",
  authClient: {
    signOut: fake.signOut,
    useSession: () => ({
      data: {
        user: { id: "self" },
        session: { id: "login", emailConfirmed: true },
      },
    }),
  },
}));
vi.mock("../apps/native/src/lib/cache", () => ({
  clearTaskCache: async () => {},
}));
vi.mock("../apps/native/src/lib/network-state", () => ({
  useNetworkState: () => ({ isConnected: true }),
}));
vi.mock("../apps/native/src/lib/push", () => ({ disablePush: async () => {} }));
vi.mock("../apps/native/src/lib/session-storage", () => ({
  resetStoredSession: async () => ({ ok: true, left: false }),
}));
vi.mock("../apps/native/src/lib/welcome-guide", () => ({
  markOpenedByNotification: () => {},
  notificationLaunch: () => false,
}));
vi.mock("../apps/native/src/lib/widgets.ios", () => ({
  clearUserWidgets: async () => {},
}));
const { WorkspaceProvider } = await vi.importActual<{
  WorkspaceProvider: (props: { children: null }) => {
    props: {
      value: {
        forgetAccount: () => Promise<boolean>;
        logout: () => Promise<void>;
      };
    };
  };
}>("../apps/native/src/lib/workspace");

const own = [
  "kotoseto.recent-emojis.self",
  "kotoseto.reported-messages.self",
] as const;
const others = [
  "kotoseto.recent-emojis.other",
  "kotoseto.reported-messages.other",
] as const;
function workspace() {
  return WorkspaceProvider({ children: null }).props.value;
}
beforeEach(() => {
  fake.index = 0;
  fake.data = { user: { id: "self" }, projects: [] } as unknown as Snapshot;
  fake.stored = new Map([...own, ...others].map((key) => [key, '["🎨"]']));
  fake.signOut.mockReset().mockResolvedValue({ error: null });
});

it("drops what this phone remembered of a deleted account, and nobody else's", async () => {
  await expect(workspace().forgetAccount()).resolves.toBe(true);
  expect([...fake.stored.keys()]).toEqual([...others]);
});

it("keeps it when only signing out", async () => {
  await workspace().logout();
  expect([...fake.stored.keys()]).toEqual([...own, ...others]);
});
