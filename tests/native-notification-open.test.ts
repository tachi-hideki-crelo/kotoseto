import type { Notification, Snapshot } from "@taskroom/shared";
import { beforeEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  index: 0,
  data: null as unknown,
  effects: [] as Array<() => unknown>,
  get: vi.fn(),
  push: vi.fn(),
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useCallback: (value: unknown) => value,
  useMemo: (create: () => unknown) => create(),
  useRef: <T>(value: T) => ({ current: value }),
  useEffect: (effect: () => unknown) => {
    fake.effects.push(effect);
  },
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
  useLastNotificationResponse: () => ({
    notification: {
      request: { content: { data: { notificationId: "notice" } } },
    },
  }),
  clearLastNotificationResponse: vi.fn(),
}));
vi.mock("expo-secure-store", () => ({}));
vi.mock("expo-router", () => ({ router: { push: fake.push } }));
vi.mock("../apps/native/src/lib/api", () => ({
  api: { notifications: { get: fake.get } },
  errorMessage: String,
  isUnauthorized: () => false,
}));
vi.mock("../apps/native/src/lib/auth", () => ({
  API_ORIGIN: "http://localhost",
  authClient: {
    useSession: () => ({
      data: { user: { id: "self" }, session: { emailConfirmed: true } },
    }),
  },
}));
vi.mock("../apps/native/src/lib/cache", () => ({}));
vi.mock("../apps/native/src/lib/network-state", () => ({
  useNetworkState: () => ({ isConnected: true }),
}));
vi.mock("../apps/native/src/lib/push", () => ({}));
vi.mock("../apps/native/src/lib/recent-emojis", () => ({}));
vi.mock("../apps/native/src/lib/reported-messages", () => ({}));
vi.mock("../apps/native/src/lib/welcome-guide", () => ({
  markOpenedByNotification: () => {},
  notificationLaunch: () => false,
}));
vi.mock("../apps/native/src/lib/widgets.ios", () => ({}));
const { WorkspaceProvider } = await vi.importActual<{
  WorkspaceProvider: (props: { children: null }) => unknown;
}>("../apps/native/src/lib/workspace");

beforeEach(() => {
  fake.index = 0;
  fake.effects = [];
  fake.data = { user: { id: "self" }, projects: [] } as unknown as Snapshot;
  fake.push.mockReset();
});

it.each<[Notification["kind"], string]>([
  ["retention", "page"],
  ["mention", "chat"],
  ["host", "chat"],
])("opens a tapped %s push on the project's %s", async (kind, mode) => {
  fake.get.mockResolvedValue({
    notification: {
      id: "notice",
      kind,
      projectId: "project-a",
      taskId: null,
      messageId: null,
    },
  });
  WorkspaceProvider({ children: null });
  fake.effects.find((effect) => String(effect).includes("notificationId"))?.();
  await vi.waitFor(() =>
    expect(fake.push).toHaveBeenCalledExactlyOnceWith({
      pathname: "/",
      params: { project: "project-a", mode },
    }),
  );
});
