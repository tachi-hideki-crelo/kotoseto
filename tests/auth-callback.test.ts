import { expect, it } from "vitest";
import { googleCallbackURL } from "../apps/web/src/lib/auth-callback";

const origin = "https://kotoseto.com";
it("keeps only an allow-listed settings target in the Google callback", () => {
  expect(googleCallbackURL(origin, "?settings=account-deletion")).toBe(
    `${origin}/?settings=account-deletion`,
  );
  expect(googleCallbackURL(origin, "?settings=google-calendar")).toBe(
    `${origin}/?settings=google-calendar`,
  );
  expect(googleCallbackURL(origin, "")).toBe(`${origin}/`);
  expect(googleCallbackURL(origin, "?settings=other")).toBe(`${origin}/`);
  expect(googleCallbackURL(origin, "?settings=")).toBe(`${origin}/`);
  expect(
    googleCallbackURL(origin, "?project=p1&settings=account-deletion&x=//evil"),
  ).toBe(`${origin}/?settings=account-deletion`);
  expect(googleCallbackURL(origin, "?next=https://evil.example")).toBe(
    `${origin}/`,
  );
});
