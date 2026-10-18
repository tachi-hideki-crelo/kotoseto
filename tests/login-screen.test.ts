import { afterEach, describe, expect, it } from "vitest";
import {
  isLoginScreenVisible,
  setLoginScreenVisible,
} from "../apps/web/src/lib/login-screen";

describe("login screen visibility", () => {
  afterEach(() => setLoginScreenVisible(false));
  it("is hidden by default and follows the last value set", () => {
    expect(isLoginScreenVisible()).toBe(false);
    setLoginScreenVisible(true);
    expect(isLoginScreenVisible()).toBe(true);
    setLoginScreenVisible(false);
    expect(isLoginScreenVisible()).toBe(false);
  });
});
