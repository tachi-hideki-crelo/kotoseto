import { SUSPENDED_MESSAGE } from "@taskroom/shared";
import { expect, it } from "vitest";
import {
  googleCallbackURL,
  oauthLoginError,
  withoutOAuthError,
} from "../apps/web/src/lib/auth-callback";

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

it("reads only the code of a Google sign-in error", () => {
  expect(oauthLoginError("?error=ACCOUNT_SUSPENDED&error_description=x")).toBe(
    SUSPENDED_MESSAGE,
  );
  expect(oauthLoginError("?error=access_denied&error_description=偽の文")).toBe(
    "Googleでログインできませんでした。もう一度お試しください。",
  );
  expect(oauthLoginError("?project=p1")).toBeNull();
});

it("drops only the error parameters from the address", () => {
  expect(
    withoutOAuthError(
      "https://a.test/?error=X&error_description=y&project=p1#h",
    ),
  ).toBe("/?project=p1#h");
  expect(withoutOAuthError("https://a.test/?error=X")).toBe("/");
});
