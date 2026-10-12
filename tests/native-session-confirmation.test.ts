import { expect, it } from "vitest";
import { confirmedSessionUserId } from "../apps/native/src/lib/session-confirmation";

it("never unlocks native cached tasks, widgets or views from an unconfirmed login", () => {
  expect(confirmedSessionUserId(null)).toBeNull();
  expect(
    confirmedSessionUserId({ user: { id: "same-cached-user" }, session: {} }),
  ).toBeNull();
  expect(
    confirmedSessionUserId({
      user: { id: "same-cached-user" },
      session: { emailConfirmed: false },
    }),
  ).toBeNull();
  expect(
    confirmedSessionUserId({
      user: { id: "same-cached-user" },
      session: { emailConfirmed: true },
    }),
  ).toBe("same-cached-user");
});
