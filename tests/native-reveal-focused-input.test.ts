import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hooks, runEffects, slotReact } from "./helpers/react-slots";

const state = vi.hoisted(() => ({
  os: "android",
  show: null as (() => void) | null,
  removed: 0,
  input: null as unknown,
}));
vi.mock("react", async (importActual) =>
  slotReact(await importActual<typeof import("react")>()),
);
vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return state.os;
    },
  },
  Keyboard: {
    addListener: (_event: string, listener: () => void) => {
      state.show = listener;
      return {
        remove() {
          state.removed += 1;
        },
      };
    },
    isVisible: () => false,
  },
  TextInput: { State: { currentlyFocusedInput: () => state.input } },
}));

const { ANDROID_REVEAL_DELAY_MS, useRevealFocusedInput } = await import(
  "../apps/native/src/lib/keyboard-safe-area"
);

// A field low in a tall sheet. `viewportHeight` is what a measurement sees, so
// a test can change it the way the sheet shrinks once the keyboard is up.
function mount() {
  const layout = { viewportHeight: 1000 };
  const scrollTo = vi.fn();
  state.input = {
    measureLayout: (
      _content: unknown,
      done: (x: number, y: number, w: number, h: number) => void,
    ) => done(0, 800, 300, 100),
    measureInWindow: (
      done: (x: number, y: number, w: number, h: number) => void,
    ) => done(0, 800, 300, 100),
  };
  const scroll = {
    current: {
      scrollTo,
      getNativeScrollRef: () => ({
        measureInWindow: (
          done: (x: number, y: number, w: number, h: number) => void,
        ) => done(0, 0, 300, layout.viewportHeight),
      }),
    },
  };
  hooks.index = 0;
  const content = useRevealFocusedInput(scroll as never);
  content.current = {} as never;
  runEffects();
  return { layout, scrollTo };
}

beforeEach(() => {
  vi.useFakeTimers();
  hooks.reset();
  state.os = "android";
  state.show = null;
  state.removed = 0;
});
afterEach(() => {
  hooks.reset();
  vi.useRealTimers();
});

describe("useRevealFocusedInput", () => {
  it("measures on Android only after the keyboard has lifted the sheet", () => {
    const { layout, scrollTo } = mount();
    state.show?.();
    // The event fires while the sheet is still at its full height.
    expect(scrollTo).not.toHaveBeenCalled();
    layout.viewportHeight = 600;
    vi.advanceTimersByTime(ANDROID_REVEAL_DELAY_MS);
    expect(scrollTo).toHaveBeenCalledWith({ y: 316, animated: true });
  });

  it("measures once on Android when the keyboard reports twice", () => {
    const { layout, scrollTo } = mount();
    layout.viewportHeight = 600;
    state.show?.();
    vi.advanceTimersByTime(ANDROID_REVEAL_DELAY_MS - 1);
    state.show?.();
    vi.advanceTimersByTime(ANDROID_REVEAL_DELAY_MS);
    expect(scrollTo).toHaveBeenCalledTimes(1);
  });

  it("leaves nothing pending on Android after the screen goes away", () => {
    const { layout, scrollTo } = mount();
    layout.viewportHeight = 600;
    state.show?.();
    hooks.reset();
    vi.advanceTimersByTime(ANDROID_REVEAL_DELAY_MS);
    expect(state.removed).toBe(1);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("measures right away on iOS, where the screen is already lifted", () => {
    state.os = "ios";
    const { layout, scrollTo } = mount();
    layout.viewportHeight = 600;
    state.show?.();
    expect(scrollTo).toHaveBeenCalledWith({ y: 316, animated: true });
  });
});
