// Settings screens that may be reopened after an external sign-in. Anything
// else in the query string is dropped so the callback never carries arbitrary input.
const SETTINGS_TARGETS = ["account-deletion", "google-calendar"];

export function googleCallbackURL(origin: string, search: string) {
  const target = new URLSearchParams(search).get("settings");
  return target && SETTINGS_TARGETS.includes(target)
    ? `${origin}/?settings=${target}`
    : `${origin}/`;
}
