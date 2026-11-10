import { ACCOUNT_SUSPENDED_CODE, SUSPENDED_MESSAGE } from "@taskroom/shared";

// Settings screens that may be reopened after an external sign-in. Anything
// else in the query string is dropped so the callback never carries arbitrary input.
const SETTINGS_TARGETS = ["account-deletion", "google-calendar"];

export function googleCallbackURL(origin: string, search: string) {
  const target = new URLSearchParams(search).get("settings");
  return target && SETTINGS_TARGETS.includes(target)
    ? `${origin}/?settings=${target}`
    : `${origin}/`;
}

// Better Auth sends a refused Google or Apple sign-in back with ?error=<code>
// (both use the same page, so the text names neither). Only the code picks the
// text; error_description can be typed into a URL by anyone, so it is never shown.
export function oauthLoginError(search: string) {
  const code = new URLSearchParams(search).get("error");
  if (!code) return null;
  return code === ACCOUNT_SUSPENDED_CODE
    ? SUSPENDED_MESSAGE
    : "ログインできませんでした。もう一度お試しください。";
}

// A URL object, not a path string: history.replaceState reads "//evil.test/"
// as another host and throws, but a URL always stays on this origin.
export function withoutOAuthError(href: string) {
  const url = new URL(href);
  url.searchParams.delete("error");
  url.searchParams.delete("error_description");
  return url;
}
