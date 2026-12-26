import type { CalendarSettings, GoogleCalendarStatus } from "@taskroom/shared";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

type Props = {
  children?: ReactNode;
  onPress?: () => void;
  accessibilityLabel?: string;
  accessibilityState?: { checked?: boolean; disabled?: boolean };
  disabled?: boolean;
};
const state = vi.hoisted(() => ({
  index: 0,
  refIndex: 0,
  values: [] as unknown[],
  refs: [] as Array<{ current: unknown }>,
  buttons: new Map<string, Props>(),
  save: vi.fn(),
  sync: vi.fn(),
  restart: vi.fn(),
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useCallback: (callback: unknown) => callback,
  useEffect: () => {},
  useRef: <T>(initial: T) => {
    const index = state.refIndex++;
    state.refs[index] ??= { current: initial };
    return state.refs[index];
  },
  useState: <T>(initial: T) => {
    const index = state.index++;
    if (!(index in state.values)) state.values[index] = initial;
    return [
      state.values[index],
      (next: T | ((previous: T) => T)) => {
        state.values[index] =
          typeof next === "function"
            ? (next as (previous: T) => T)(state.values[index] as T)
            : next;
      },
    ];
  },
}));
function host({ children }: Props) {
  return createElement("div", {}, children);
}
vi.mock("react-native", () => ({
  AppState: { currentState: "active" },
  Platform: { OS: "android" },
  View: host,
  Text: host,
  ScrollView: host,
  StyleSheet: { create: <T>(styles: T) => styles },
  Pressable: (props: Props) => {
    state.buttons.set(props.accessibilityLabel ?? "", props);
    return createElement(host, {}, props.children);
  },
}));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaView: host }));
vi.mock("../apps/native/src/components/SettingsMenu", () => ({
  SettingsHeader: () => null,
}));
vi.mock("../apps/native/src/lib/api", () => ({
  api: {
    googleCalendar: {
      save: state.save,
      sync: state.sync,
      restartCreation: state.restart,
    },
  },
  errorMessage: (cause: unknown) =>
    cause instanceof Error ? cause.message : String(cause),
}));
vi.mock("../apps/native/src/lib/auth", () => ({ authClient: {} }));
vi.mock("../apps/native/src/lib/theme", () => ({
  useThemedStyles: (create: (colors: object) => unknown) => ({
    styles: create({}),
    colors: {},
  }),
}));
vi.mock("../apps/native/src/lib/workspace", () => ({
  useWorkspace: () => ({
    userId: "owner",
    editable: true,
    data: { user: { id: "owner" }, projects: [] },
  }),
}));
const { default: GoogleCalendarRoute } = await vi.importActual<{
  default: () => ReactNode;
}>("../apps/native/src/app/google-calendar");

const notice = "Googleカレンダー連携は、今のプランでは使えません";
const toggle = "自動同期をONにする";
const connected: GoogleCalendarStatus = {
  available: true,
  authorized: true,
  enabled: true,
  taskScope: "assigned",
  projectIds: [],
  version: 3,
  calendarCreated: true,
  syncing: false,
  creationUncertain: true,
  calendarMissing: false,
  lastSyncAt: null,
  error: null,
  planAllowed: true,
};
function open(status: Partial<GoogleCalendarStatus>) {
  const next = { ...connected, ...status };
  const form: CalendarSettings = {
    enabled: next.enabled,
    taskScope: next.taskScope,
    projectIds: next.projectIds,
    version: next.version,
  };
  state.values = [next, form];
}
function render() {
  state.index = state.refIndex = 0;
  state.buttons.clear();
  return renderToStaticMarkup(createElement(GoogleCalendarRoute));
}
const disabled = (label: string) => state.buttons.get(label)?.disabled;
beforeEach(() => {
  state.refs = [];
  state.save.mockReset().mockResolvedValue({ ...connected, version: 4 });
  state.sync.mockReset().mockResolvedValue({});
  state.restart.mockReset().mockResolvedValue(connected);
});

it("stops syncing on a plan without the calendar but still turns it off", async () => {
  open({ planAllowed: false });
  expect(render()).toContain(notice);
  expect(disabled("設定を保存")).toBe(true);
  expect(disabled("今すぐ同期")).toBe(true);
  expect(disabled("専用カレンダーの作成をやり直す")).toBe(true);
  expect(disabled(toggle)).toBe(false);
  state.buttons.get(toggle)?.onPress?.();
  render();
  // Off: it cannot be turned on again, and off can be saved.
  expect(state.buttons.get(toggle)).toMatchObject({
    disabled: true,
    accessibilityState: { checked: false, disabled: true },
  });
  expect(disabled("設定を保存")).toBe(false);
  state.buttons.get("設定を保存")?.onPress?.();
  await vi.waitFor(() =>
    expect(state.save).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: false }),
    ),
  );
});

it("also stops the confirmation of a re-creation that was already asked for", () => {
  open({ planAllowed: false });
  // status, form, error, readError, notice, busy, resetReady
  state.values[6] = true;
  render();
  expect(disabled("確認して作成をやり直す")).toBe(true);
  expect(disabled("キャンセル")).toBe(false);
});

it.each([true, undefined])(
  "works as before when planAllowed is %s",
  (planAllowed) => {
    open({ planAllowed });
    expect(render()).not.toContain(notice);
    for (const label of [
      toggle,
      "設定を保存",
      "今すぐ同期",
      "専用カレンダーの作成をやり直す",
    ])
      expect(disabled(label), label).toBe(false);
    open({ planAllowed, enabled: false });
    render();
    expect(disabled(toggle)).toBe(false);
  },
);

it("shows the server's refusal when the plan ended after the screen opened", async () => {
  state.save.mockRejectedValueOnce(new Error(notice));
  open({});
  render();
  state.buttons.get("設定を保存")?.onPress?.();
  await vi.waitFor(() => expect(state.values[2]).toBe(notice));
  expect(render()).toContain(notice);
});
