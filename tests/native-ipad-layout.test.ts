import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ os: "ios", pad: true }));
vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return state.os;
    },
    get isPad() {
      return state.pad;
    },
  },
}));

const { ipadContentWidth, onIpad } = await import(
  "../apps/native/src/lib/ipad-layout"
);

beforeEach(() => {
  state.os = "ios";
  state.pad = true;
});

describe("native iPad content width", () => {
  it("caps and centers the content on iPad", () => {
    expect(ipadContentWidth(720)).toEqual({
      width: "100%",
      maxWidth: 720,
      alignSelf: "center",
    });
    expect(onIpad()).toBe(true);
  });

  it("leaves iPhone as it is", () => {
    state.pad = false;
    expect(ipadContentWidth(720)).toBeNull();
    expect(onIpad()).toBe(false);
  });

  it("leaves Android tablets as they are", () => {
    state.os = "android";
    state.pad = false;
    expect(ipadContentWidth(720)).toBeNull();
    expect(onIpad()).toBe(false);
  });
});
