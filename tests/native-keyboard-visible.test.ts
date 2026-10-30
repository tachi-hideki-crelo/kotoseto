import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ os: "ios" }));
vi.mock("react-native", () => ({
  Keyboard: { addListener: vi.fn(), isVisible: () => false },
  Platform: {
    get OS() {
      return state.os;
    },
  },
}));

const { keyboardEvents } = await import(
  "../apps/native/src/lib/use-keyboard-visible"
);

beforeEach(() => {
  state.os = "ios";
});

it("follows the iOS keyboard animation on both show and hide", () => {
  // The root KeyboardAvoidingView drops its padding at will-hide, so the
  // bottom inset and navigation must come back at the same moment.
  expect(keyboardEvents()).toEqual({
    show: "keyboardWillShow",
    hide: "keyboardWillHide",
  });
});

it("keeps Android on the did events", () => {
  state.os = "android";
  expect(keyboardEvents()).toEqual({
    show: "keyboardDidShow",
    hide: "keyboardDidHide",
  });
});
