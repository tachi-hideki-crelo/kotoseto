import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const read = (path: string) =>
  JSON.parse(
    readFileSync(new URL(`../apps/native/${path}`, import.meta.url), "utf8"),
  );
const app = read("app.json").expo;
const eas = read("eas.json");

describe("iOS App Store build settings", () => {
  it("has a store profile that builds with the same Bun as the preview APK", () => {
    expect(eas.build.preview?.bun).toBeDefined();
    expect(eas.build.production).toMatchObject({
      distribution: "store",
      bun: eas.build.preview.bun,
    });
  });

  it("gives iOS a build number that App Store Connect can order", () => {
    expect(app.ios.buildNumber).toMatch(/^[1-9]\d*$/);
  });

  it("declares that the app uses only exempt encryption", () => {
    expect(app.ios.config).toEqual({ usesNonExemptEncryption: false });
  });

  it("gives the reasons for the UserDefaults the widgets share through the App Group", () => {
    expect(app.ios.privacyManifests).toEqual({
      NSPrivacyAccessedAPITypes: [
        {
          NSPrivacyAccessedAPIType: "NSPrivacyAccessedAPICategoryUserDefaults",
          NSPrivacyAccessedAPITypeReasons: ["CA92.1", "1C8F.1"],
        },
      ],
    });
  });
});

describe("widget extension privacy manifest", () => {
  it("points at a config plugin that exists", () => {
    const plugin = createRequire(import.meta.url)(
      "../apps/native/plugins/withWidgetPrivacyManifest.cjs",
    );
    expect(typeof plugin).toBe("function");
  });

  it("runs before expo-widgets so its mod sees the extension target", () => {
    const names = app.plugins.map((plugin: string | [string, unknown]) =>
      Array.isArray(plugin) ? plugin[0] : plugin,
    );
    expect(names).toContain("./plugins/withWidgetPrivacyManifest.cjs");
    expect(
      names.indexOf("./plugins/withWidgetPrivacyManifest.cjs"),
    ).toBeLessThan(names.indexOf("expo-widgets"));
  });
});
