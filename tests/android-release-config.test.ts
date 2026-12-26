import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import {
  directApkKey,
  parseNativeRelease,
} from "../packages/api/src/native-release";

const read = (path: string) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

// A mistake here is silent in production: invalid metadata is never offered,
// so nobody would be told about the update.
it("offers a valid Android release that is not ahead of the app's own version", () => {
  const line = read("apps/server/wrangler.jsonc").match(
    /^\s*"ANDROID_RELEASE":\s*("(?:[^"\\]|\\.)*")/m,
  );
  if (!line?.[1]) throw new Error("Missing ANDROID_RELEASE");
  const release = parseNativeRelease(JSON.parse(line[1]));
  if (!release) throw new Error("Invalid ANDROID_RELEASE");
  expect(directApkKey(release)).toContain(release.sha256);
  expect(release.notes.trim()).not.toBe("");
  // The app's version is raised before its APK is built and released, so the
  // offered one may be older, never newer.
  const { expo } = JSON.parse(read("apps/native/app.json"));
  expect(release.versionCode).toBeLessThanOrEqual(expo.android.versionCode);
  if (release.versionCode === expo.android.versionCode)
    expect(release.version).toBe(expo.version);
});
