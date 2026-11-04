import type { Snapshot } from "@taskroom/shared";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

interface ButtonProps {
  onPress: () => void;
  disabled?: boolean;
  accessibilityRole?: string;
  accessibilityState?: { checked?: boolean };
  ref?: unknown;
}
interface InputProps {
  value: string;
  maxLength?: number;
  onChangeText: (text: string) => void;
}
const state = vi.hoisted(() => ({
  // Hook slots, indexed by call order; render() replays them like React does.
  slots: [] as unknown[],
  slotIndex: 0,
  dirty: false,
  buttons: new Map<string, ButtonProps>(),
  inputs: new Map<string, InputProps>(),
  sheet: null as {
    title: string;
    visible: boolean;
    onClose: () => void;
  } | null,
  scrollProps: null as { ref?: unknown; innerViewRef?: unknown } | null,
  reveal: vi.fn(),
  contentRef: { current: null },
  create: vi.fn(),
  add: vi.fn(),
  uuid: 0,
  os: "ios" as "ios" | "android",
  announce: vi.fn(),
}));
vi.mock("react", async (original) => {
  const actual = await original<typeof import("react")>();
  return {
    ...actual,
    useState: <T>(initial: T) => {
      const index = state.slotIndex++;
      if (!(index in state.slots)) state.slots[index] = initial;
      return [
        state.slots[index] as T,
        (next: T | ((current: T) => T)) => {
          const current = state.slots[index] as T;
          const value =
            typeof next === "function"
              ? (next as (current: T) => T)(current)
              : next;
          if (!Object.is(value, current)) state.dirty = true;
          state.slots[index] = value;
        },
      ];
    },
    useRef: <T>(initial: T) => {
      const index = state.slotIndex++;
      if (!(index in state.slots)) state.slots[index] = { current: initial };
      return state.slots[index] as { current: T };
    },
  };
});
type HostProps = { children?: ReactNode };
function host({ children }: HostProps) {
  return createElement("div", {}, children);
}
vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return state.os;
    },
  },
  AccessibilityInfo: { announceForAccessibility: state.announce },
  View: host,
  ScrollView: (
    props: HostProps & { ref?: unknown; innerViewRef?: unknown },
  ) => {
    state.scrollProps = props;
    return host(props);
  },
  StyleSheet: { create: <T>(styles: T) => styles },
  Text: ({
    children,
    accessibilityRole,
  }: HostProps & { accessibilityRole?: string }) =>
    createElement("span", { "data-role": accessibilityRole }, children),
  TextInput: (props: InputProps & { accessibilityLabel?: string }) => {
    if (props.accessibilityLabel)
      state.inputs.set(props.accessibilityLabel, props);
    return createElement("input", { value: props.value, readOnly: true });
  },
  Pressable: (props: HostProps & ButtonProps) => {
    const label = renderToStaticMarkup(
      createElement(host, {}, props.children),
    ).replace(/<[^>]*>/g, "");
    state.buttons.set(label, props);
    return createElement("button", { type: "button" }, props.children);
  },
}));
vi.mock("../apps/native/src/lib/keyboard-safe-area", () => ({
  useRevealFocusedInput: (...args: unknown[]) => {
    state.reveal(...args);
    return state.contentRef;
  },
}));
vi.mock("expo-crypto", () => ({
  randomUUID: () => `operation-${++state.uuid}`,
}));
vi.mock("expo-sqlite/kv-store", () => {
  const map = new Map<string, string>();
  return {
    default: {
      getItemSync: (key: string) => map.get(key) ?? null,
      setItemSync: (key: string, value: string) => map.set(key, value),
      removeItemSync: (key: string) => map.delete(key),
    },
  };
});
vi.mock("../apps/native/src/lib/theme", () => ({
  useThemedStyles: (create: (colors: object) => unknown) => ({
    colors: {},
    styles: create({}),
  }),
}));
vi.mock("../apps/native/src/lib/api", () => ({
  api: {
    reports: { create: state.create },
    blocks: { add: state.add },
  },
  errorMessage: (cause: unknown) =>
    cause instanceof Error ? cause.message : "処理を完了できませんでした",
}));
vi.mock("../apps/native/src/components/ModalSheet", () => ({
  ModalSheet: (props: {
    title: string;
    visible: boolean;
    onClose: () => void;
    children?: ReactNode;
  }) => {
    state.sheet = props;
    return props.visible
      ? createElement("section", {}, props.title, props.children)
      : null;
  },
}));

import { SafetySheet } from "../apps/native/src/components/SafetySheet";
import {
  clearReportedMessages,
  reportedMessageIds,
} from "../apps/native/src/lib/reported-messages";

const onClose = vi.fn();
const onDone = vi.fn();
const onChanged = vi.fn();
let props: Parameters<typeof SafetySheet>[0];
function snapshot(blockedUserIds: string[] = []) {
  return { user: { id: "u1" }, blockedUserIds } as unknown as Snapshot;
}
function render() {
  let html = "";
  // A state change during render re-renders at once, as React does.
  for (let pass = 0; pass < 5; pass++) {
    state.slotIndex = 0;
    state.dirty = false;
    state.buttons.clear();
    state.inputs.clear();
    state.reveal.mockClear();
    html = renderToStaticMarkup(createElement(SafetySheet, props));
    if (!state.dirty) break;
  }
  return html;
}
function button(label: string) {
  const found = state.buttons.get(label);
  if (!found) throw new Error(`no button: ${label}`);
  return found;
}
function press(label: string) {
  button(label).onPress();
  return render();
}
function input(label: string) {
  const found = state.inputs.get(label);
  if (!found) throw new Error(`no input: ${label}`);
  return found;
}
function open(view: "report" | "block") {
  render();
  press(view === "report" ? "通報する" : "ブロックする");
}
function operationIds() {
  return state.create.mock.calls.map(([call]) => call.operationId);
}
beforeEach(() => {
  state.slots = [];
  state.uuid = 0;
  state.os = "ios";
  clearReportedMessages("u1");
  vi.clearAllMocks();
  state.create.mockReset().mockResolvedValue({});
  state.add.mockReset().mockResolvedValue({});
  props = {
    snapshot: snapshot(),
    target: { userId: "u2", name: "ユーザー2", messageId: "m1" },
    visible: true,
    disabled: false,
    onClose,
    onDone,
    onChanged,
  };
});

describe("native safety sheet", () => {
  it("sends a report with the also-block default and clears the draft", async () => {
    open("report");
    press("嫌がらせ・いじめ");
    expect(button("嫌がらせ・いじめ").accessibilityRole).toBe("radio");
    expect(button("嫌がらせ・いじめ").accessibilityState?.checked).toBe(true);
    expect(button("この人もブロックする").accessibilityRole).toBe("checkbox");
    expect(button("この人もブロックする").accessibilityState?.checked).toBe(
      true,
    );
    input("詳しい内容（任意）").onChangeText("相手の発言");
    render();
    press("通報を送信");
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(state.create).toHaveBeenCalledTimes(1);
    expect(state.create).toHaveBeenCalledWith({
      operationId: "operation-1",
      targetUserId: "u2",
      messageId: "m1",
      reason: "harassment",
      note: "相手の発言",
      block: true,
    });
    expect(onDone).toHaveBeenCalledWith(
      "通報を受け付けました。できるだけ早く確認します。",
    );
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(reportedMessageIds("u1")).toContain("m1");
    render();
    expect(button("嫌がらせ・いじめ").accessibilityState?.checked).toBe(false);
    expect(input("詳しい内容（任意）").value).toBe("");
    expect(button("この人もブロックする").accessibilityState?.checked).toBe(
      true,
    );
  });

  it("reveals the note and the send button above the keyboard", () => {
    open("report");
    expect(state.reveal).toHaveBeenCalledTimes(1);
    const [scroll, sendButton] = state.reveal.mock.calls[0];
    expect(state.scrollProps?.ref).toBe(scroll);
    expect(state.scrollProps?.innerViewRef).toBe(state.contentRef);
    expect(button("通報を送信").ref).toBe(sendButton);
  });

  it("does not offer or send a block for someone already blocked", async () => {
    props.snapshot = snapshot(["u2"]);
    render();
    expect(state.buttons.has("通報する")).toBe(true);
    expect(state.buttons.has("ブロックする")).toBe(false);
    press("通報する");
    expect(state.buttons.has("この人もブロックする")).toBe(false);
    press("スパム");
    press("通報を送信");
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(state.create).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "spam", block: false }),
    );
  });

  it("sends a block only when the box is still ticked", async () => {
    open("report");
    press("この人もブロックする");
    expect(button("この人もブロックする").accessibilityState?.checked).toBe(
      false,
    );
    press("その他");
    press("通報を送信");
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(state.create).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "other", block: false }),
    );
  });

  it("cannot send without a reason, and limits the note to 1000", () => {
    open("report");
    expect(button("通報を送信").disabled).toBe(true);
    press("通報を送信");
    expect(state.create).not.toHaveBeenCalled();
    expect(input("詳しい内容（任意）").maxLength).toBe(1000);
    press("スパム");
    expect(button("通報を送信").disabled).toBe(false);
  });

  it("keeps the sheet and the draft and reuses the operation id after a failure", async () => {
    state.create.mockRejectedValueOnce(
      new Error("通報の数が上限に達しました。時間をおいてください。"),
    );
    open("report");
    press("嫌がらせ・いじめ");
    input("詳しい内容（任意）").onChangeText("相手の発言");
    render();
    press("通報を送信");
    await vi.waitFor(() =>
      expect(render()).toContain("通報の数が上限に達しました。"),
    );
    expect(render()).toContain('data-role="alert"');
    expect(onClose).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
    expect(reportedMessageIds("u1")).not.toContain("m1");
    expect(input("詳しい内容（任意）").value).toBe("相手の発言");
    expect(button("嫌がらせ・いじめ").accessibilityState?.checked).toBe(true);
    press("通報を送信");
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
    const [first, second] = operationIds();
    expect(first).toBe(second);
    expect(render()).not.toContain('data-role="alert"');
    // A sent report discards the id: the same report later is a new one.
    press("嫌がらせ・いじめ");
    input("詳しい内容（任意）").onChangeText("相手の発言");
    render();
    press("通報を送信");
    await vi.waitFor(() => expect(state.create).toHaveBeenCalledTimes(3));
    expect(operationIds()[2]).not.toBe(first);
  });

  it("sends only once on a double press, and cannot be closed meanwhile", async () => {
    let finish: (value: unknown) => void = () => {};
    state.create.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    open("report");
    press("スパム");
    const submit = button("通報を送信");
    submit.onPress();
    submit.onPress();
    expect(state.create).toHaveBeenCalledTimes(1);
    expect(render()).toContain("送信中…");
    expect(button("送信中…").disabled).toBe(true);
    expect(button("キャンセル").disabled).toBe(true);
    state.sheet?.onClose();
    button("キャンセル").onPress();
    expect(onClose).not.toHaveBeenCalled();
    finish({});
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(state.create).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("does nothing while disabled, but still closes", async () => {
    props.disabled = true;
    open("report");
    press("スパム");
    expect(button("通報を送信").disabled).toBe(true);
    press("通報を送信");
    press("キャンセル");
    expect(onClose).toHaveBeenCalledTimes(1);
    press("戻る");
    press("ブロックする");
    expect(button("ブロックする").disabled).toBe(true);
    press("ブロックする");
    await Promise.resolve();
    expect(state.create).not.toHaveBeenCalled();
    expect(state.add).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
    expect(onChanged).not.toHaveBeenCalled();
  });

  it("explains why the buttons are dimmed while offline", () => {
    const hint = "送信するにはオンラインでログインしてください。";
    open("report");
    expect(render()).not.toContain(hint);
    props.disabled = true;
    expect(render()).toContain(hint);
    press("戻る");
    const block = press("ブロックする");
    expect(block).toContain(hint);
    props.disabled = false;
    expect(render()).not.toContain(hint);
  });

  it("blocks after the confirmation and says so", async () => {
    render();
    expect(state.sheet?.title).toBe("ユーザー2について");
    const html = press("ブロックする");
    expect(state.sheet?.title).toBe("ユーザー2をブロックしますか？");
    expect(html).toContain(
      "相手の投稿は畳んで表示され、相手からの通知と招待が届かなくなります。タスクやプロジェクトの共有はそのままです。相手には知らされません。解除は「設定」→「ブロック中のユーザー」からできます。",
    );
    expect(state.add).not.toHaveBeenCalled();
    press("ブロックする");
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(state.add).toHaveBeenCalledWith({
      operationId: "operation-1",
      userId: "u2",
    });
    expect(onDone).toHaveBeenCalledWith("ブロックしました");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("announces the outcome to VoiceOver on iOS", async () => {
    render();
    press("ブロックする");
    press("ブロックする");
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(state.announce).toHaveBeenCalledTimes(1);
    expect(state.announce).toHaveBeenCalledWith("ブロックしました");
  });

  it("leaves the announcement to the live region on Android", async () => {
    state.os = "android";
    render();
    press("ブロックする");
    press("ブロックする");
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(onDone).toHaveBeenCalledWith("ブロックしました");
    expect(state.announce).not.toHaveBeenCalled();
  });

  it("keeps the block sheet open with the error and reuses the operation id", async () => {
    state.add.mockRejectedValueOnce(new Error("見つかりません"));
    open("block");
    press("ブロックする");
    await vi.waitFor(() => expect(render()).toContain("見つかりません"));
    expect(render()).toContain('data-role="alert"');
    expect(onClose).not.toHaveBeenCalled();
    press("ブロックする");
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(state.add.mock.calls[0][0].operationId).toBe(
      state.add.mock.calls[1][0].operationId,
    );
  });

  it("does not remember a person report as a message", async () => {
    props.target = { userId: "u2", name: "ユーザー2" };
    render();
    expect(press("通報する")).toContain("通報の理由");
    press("スパム");
    press("通報を送信");
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(state.create).toHaveBeenCalledWith(
      expect.objectContaining({ targetUserId: "u2", messageId: undefined }),
    );
    expect(reportedMessageIds("u1")).toEqual([]);
  });

  it("stays a success when onChanged throws or rejects", async () => {
    onChanged.mockImplementationOnce(() => {
      throw new Error("再読み込みできません");
    });
    open("block");
    press("ブロックする");
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(render()).not.toContain('data-role="alert"');
    onChanged.mockReturnValueOnce(Promise.reject(new Error("再読み込み失敗")));
    press("ブロックする");
    await vi.waitFor(() => expect(state.add).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(onChanged).toHaveBeenCalledTimes(2));
    expect(onDone).toHaveBeenCalledTimes(2);
    expect(render()).not.toContain('data-role="alert"');
  });

  it("returns to the menu when shown again, keeping an unsent draft", () => {
    open("report");
    press("スパム");
    input("詳しい内容（任意）").onChangeText("書きかけ");
    render();
    props = { ...props, visible: false };
    expect(render()).not.toContain("通報の理由");
    props = { ...props, visible: true };
    const html = render();
    expect(state.sheet?.title).toBe("ユーザー2について");
    expect(html).not.toContain("通報の理由");
    press("通報する");
    expect(button("スパム").accessibilityState?.checked).toBe(true);
    expect(input("詳しい内容（任意）").value).toBe("書きかけ");
  });
});
