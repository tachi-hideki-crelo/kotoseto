import { ORPCError } from "@orpc/client";
import { type ComponentType, createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  deletedButLocalDataKept,
  localCleanupFailed,
  loggedOutButLocalDataKept,
} from "../apps/native/src/lib/account-deletion";
import {
  clearStoredSession,
  resetStoredSession,
  sessionStorageKeys,
} from "../apps/native/src/lib/session-storage";
import {
  accountDeletionBillingNote,
  deletionOutcomeUnknown,
  deletionSignedOut,
} from "../packages/shared/src/account-deletion";
import type { AccountDeletionPlan } from "../packages/shared/src/index";
import { hooks, runEffects } from "./helpers/react-slots";

interface HostProps {
  children?: ReactNode;
}
const state = vi.hoisted(() => ({
  buttons: new Map<string, () => void>(),
  prepare: vi.fn(),
}));
vi.mock("react", async (original) => {
  const { slotReact } = await import("./helpers/react-slots");
  return slotReact(await original<typeof import("react")>());
});
function host({ children }: HostProps) {
  return createElement("div", {}, children);
}
vi.mock("react-native", () => ({
  View: host,
  ScrollView: host,
  Text: ({ children }: HostProps) => createElement("span", {}, children),
  TextInput: () => null,
  ActivityIndicator: () => null,
  Alert: { alert: vi.fn() },
  StyleSheet: { create: <T>(styles: T) => styles },
  Pressable: ({ children, onPress }: HostProps & { onPress: () => void }) => {
    const label = renderToStaticMarkup(
      createElement(host, {}, children),
    ).replace(/<[^>]*>/g, "");
    state.buttons.set(label, onPress);
    return createElement("button", { type: "button" }, children);
  },
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: host }));
vi.mock("expo-crypto", () => ({ randomUUID: () => "operation" }));
vi.mock("expo-router", () => ({ router: { back: vi.fn(), replace: vi.fn() } }));
vi.mock("../apps/native/src/lib/theme", () => ({
  useThemedStyles: (create: (colors: object) => unknown) => ({
    colors: {},
    styles: create({}),
  }),
}));
vi.mock("../apps/native/src/lib/ipad-layout", () => ({
  ipadContentWidth: () => ({}),
}));
vi.mock("../apps/native/src/lib/workspace", () => ({
  useWorkspace: () => ({ userId: "u", editable: true }),
}));
vi.mock("../apps/native/src/lib/api", () => ({
  api: { account: { prepareDeletion: state.prepare } },
  errorMessage: String,
}));
vi.mock("../apps/native/src/components/SettingsMenu", () => ({
  SettingsHeader: () => null,
}));

// Loaded with importActual so the root type-check does not follow the native
// sources (the app's platform-aware TypeScript config checks them separately).
const { default: AccountDeletionRoute } = await vi.importActual<{
  default: ComponentType;
}>("../apps/native/src/app/account-deletion");

async function render() {
  let html = "";
  for (let pass = 0; pass < 20; pass++) {
    hooks.index = 0;
    hooks.dirty = false;
    state.buttons.clear();
    html = renderToStaticMarkup(createElement(AccountDeletionRoute));
    const ran = runEffects();
    await new Promise((resolve) => setTimeout(resolve, 0));
    if (!ran && !hooks.dirty) break;
  }
  return html;
}
async function confirmationStep(billing?: AccountDeletionPlan["billing"]) {
  state.prepare.mockResolvedValue({
    blocked: false,
    shared: [],
    solo: [],
    ...(billing && { billing }),
  });
  await render();
  state.buttons.get("次へ")?.();
  const html = await render();
  expect(html).toContain("消えるもの");
  return html;
}

describe("the confirmation step of the app's screen", () => {
  beforeEach(() => hooks.reset());

  it.each(["web", "app_store", "play_store"] as const)(
    "says what becomes of a Plus bought on %s",
    async (store) => {
      const html = await confirmationStep(store);
      expect(html).toContain("プラスの契約");
      expect(html).toContain(accountDeletionBillingNote(store));
    },
  );

  it("does not mention Plus without a purchase", async () => {
    expect(await confirmationStep()).not.toContain("プラス");
  });
});

it("treats anything but a definite server rejection as an unknown outcome", () => {
  expect(deletionOutcomeUnknown(new TypeError("Network request failed"))).toBe(
    true,
  );
  expect(deletionOutcomeUnknown(new ORPCError("UNAUTHORIZED"))).toBe(true);
  expect(deletionOutcomeUnknown(new ORPCError("INTERNAL_SERVER_ERROR"))).toBe(
    true,
  );
  expect(deletionOutcomeUnknown(new ORPCError("BAD_GATEWAY"))).toBe(true);
  expect(deletionOutcomeUnknown(new ORPCError("FORBIDDEN"))).toBe(false);
  expect(deletionOutcomeUnknown(new ORPCError("BAD_REQUEST"))).toBe(false);
  expect(deletionOutcomeUnknown(new ORPCError("CONFLICT"))).toBe(false);
});

it("leaves like a deletion only when the session is gone", () => {
  expect(deletionSignedOut(new ORPCError("UNAUTHORIZED"))).toBe(true);
  expect(deletionSignedOut({ status: 401 })).toBe(true);
  expect(deletionSignedOut(new TypeError("Network request failed"))).toBe(
    false,
  );
  expect(deletionSignedOut(new ORPCError("INTERNAL_SERVER_ERROR"))).toBe(false);
  expect(deletionSignedOut(new ORPCError("CONFLICT"))).toBe(false);
  expect(deletionSignedOut(null)).toBe(false);
});

function memoryStorage(initial: Record<string, string>) {
  const items = new Map(Object.entries(initial));
  return {
    items,
    getItemAsync: async (key: string) => items.get(key) ?? null,
    setItemAsync: async (key: string, value: string) => {
      items.set(key, value);
    },
  };
}

it("resets the stored session cookie and cached session that sign-out left behind", async () => {
  expect(sessionStorageKeys("kotoseto")).toEqual([
    "kotoseto_cookie",
    "kotoseto_session_data",
  ]);
  const storage = memoryStorage({
    kotoseto_cookie: '{"better-auth.session_token":{"value":"x"}}',
    kotoseto_session_data: '{"user":{"id":"u"}}',
    other: "kept",
  });
  expect(await clearStoredSession(storage, "kotoseto")).toBe(true);
  expect(storage.items.get("kotoseto_cookie")).toBe("{}");
  expect(storage.items.get("kotoseto_session_data")).toBe("{}");
  expect(storage.items.get("other")).toBe("kept");
  // Nothing left to clear the second time.
  expect(await clearStoredSession(storage, "kotoseto")).toBe(false);
  expect(await clearStoredSession(memoryStorage({}), "kotoseto")).toBe(false);
});

it("reports a secure store failure instead of treating it as cleared", async () => {
  const broken = {
    getItemAsync: async () => {
      throw new Error("keychain unavailable");
    },
    setItemAsync: async () => undefined,
  };
  expect(await resetStoredSession(broken, "kotoseto")).toEqual({
    left: false,
    ok: false,
  });
  expect(
    await resetStoredSession(
      memoryStorage({ kotoseto_cookie: "x" }),
      "kotoseto",
    ),
  ).toEqual({ left: true, ok: true });
});

it("reports a failed local cleanup with the logout wording", () => {
  const ok = { status: "fulfilled", value: undefined } as const;
  const failed = { status: "rejected", reason: new Error("x") } as const;
  expect(localCleanupFailed([ok, ok])).toBe(false);
  expect(localCleanupFailed([ok, failed])).toBe(true);
  expect(loggedOutButLocalDataKept).toBe(
    "ログアウトしましたが、端末内のデータを削除できませんでした。アプリデータを削除してください。",
  );
  expect(deletedButLocalDataKept).toBe(
    "退会しましたが、端末内のデータを削除できませんでした。アプリデータを削除してください。",
  );
});
