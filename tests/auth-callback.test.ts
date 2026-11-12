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

it("reads only the code of a Google or Apple sign-in error", () => {
  expect(oauthLoginError("?error=ACCOUNT_SUSPENDED&error_description=x")).toBe(
    SUSPENDED_MESSAGE,
  );
  // Google and Apple share the error page, so the text names neither.
  for (const code of [
    "access_denied",
    "user_cancelled_authorize",
    "account_not_linked",
  ])
    expect(oauthLoginError(`?error=${code}&error_description=偽の文`)).toBe(
      "ログインできませんでした。もう一度お試しください。",
    );
  expect(oauthLoginError("?project=p1")).toBeNull();
});

it("drops only the error parameters from the address", () => {
  expect(
    withoutOAuthError(
      "https://a.test/?error=X&error_description=y&project=p1#h",
    ).href,
  ).toBe("https://a.test/?project=p1#h");
  expect(withoutOAuthError("https://a.test/?error=X").href).toBe(
    "https://a.test/",
  );
});

it("stays on this origin when the path starts with a double slash", () => {
  // "//evil.test/" alone would be read as another host by history.replaceState.
  const cleaned = withoutOAuthError("https://app.test//evil.test/?error=x");
  expect(cleaned).toBeInstanceOf(URL);
  expect(cleaned.origin).toBe("https://app.test");
  expect(cleaned.pathname).toBe("//evil.test/");
  expect(cleaned.search).toBe("");
});
