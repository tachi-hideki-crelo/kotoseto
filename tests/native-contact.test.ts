import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CONTACT_FORM } from "../packages/shared/src/index";

const state = vi.hoisted(() => ({
  os: "ios",
  version: "18.2" as string | number,
  release: undefined as string | undefined,
  noConstants: false,
  openURL: vi.fn(async (_url: string) => true),
  installedAppVersion: vi.fn(async () => ({
    version: "0.1.52",
    versionCode: 0,
  })),
}));
vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return state.os;
    },
    get Version() {
      return state.version;
    },
    get constants() {
      return state.noConstants ? undefined : { Release: state.release };
    },
  },
  Linking: { openURL: state.openURL },
}));
vi.mock("../apps/native/src/lib/app-updates", () => ({
  installedAppVersion: state.installedAppVersion,
}));

const { contactEnvironment, openContactForm } = await import(
  "../apps/native/src/lib/contact"
);

const environmentOf = (url: string) =>
  new URL(url).searchParams.get(CONTACT_FORM.environmentEntry);

beforeEach(() => {
  state.os = "ios";
  state.version = "18.2";
  state.release = undefined;
  state.noConstants = false;
  state.openURL.mockClear();
  state.installedAppVersion.mockReset();
  state.installedAppVersion.mockResolvedValue({
    version: "0.1.52",
    versionCode: 0,
  });
});

describe("contactEnvironment", () => {
  it("names the OS, its version and the app version", () => {
    expect(contactEnvironment("ios", "18.2", "0.1.52")).toBe(
      "iOS 18.2 / アプリ 0.1.52",
    );
    expect(contactEnvironment("android", "15 (API 35)", "0.1.52")).toBe(
      "Android 15 (API 35) / アプリ 0.1.52",
    );
    expect(contactEnvironment("ios", "18.2", null)).toBe(
      "iOS 18.2 / アプリ 不明",
    );
  });

  it("leaves out a version the platform does not report", async () => {
    state.os = "web";
    state.version = undefined as unknown as string;
    await openContactForm();
    expect(environmentOf(state.openURL.mock.calls[0][0])).toBe(
      "web / アプリ 0.1.52",
    );
  });
});

describe("openContactForm", () => {
  it("opens the form with this device's environment", async () => {
    await openContactForm();
    expect(state.openURL).toHaveBeenCalledTimes(1);
    expect(environmentOf(state.openURL.mock.calls[0][0])).toBe(
      "iOS 18.2 / アプリ 0.1.52",
    );
  });

  it("still opens the form when the app version cannot be read", async () => {
    state.os = "android";
    state.version = 35;
    state.release = "15";
    state.installedAppVersion.mockRejectedValue(new Error("no module"));
    await openContactForm();
    expect(environmentOf(state.openURL.mock.calls[0][0])).toBe(
      "Android 15 (API 35) / アプリ 不明",
    );
  });

  it("opens the form when Android reports no constants", async () => {
    state.os = "android";
    state.version = 35;
    state.noConstants = true;
    await openContactForm();
    expect(environmentOf(state.openURL.mock.calls[0][0])).toBe(
      "Android API 35 / アプリ 0.1.52",
    );
  });

  it("does not throw when the browser cannot open", async () => {
    state.openURL.mockRejectedValueOnce(new Error("no browser"));
    await expect(openContactForm()).resolves.toBeUndefined();
  });
});

describe("entry points", () => {
  it("settings show the contact row under the app section, signed in or not", () => {
    const source = readFileSync("apps/native/src/app/settings.tsx", "utf8");
    const about = source.indexOf(">アプリについて<");
    const row = source.indexOf('title="お問い合わせ"');
    expect(about).toBeGreaterThan(-1);
    expect(row).toBeGreaterThan(about);
    // The app section sits outside the `!data ? … : …` branch.
    expect(source.lastIndexOf("</>", about)).toBeGreaterThan(-1);
    expect(source.slice(about, row)).not.toContain("data");
    expect(source).toContain("openContactForm");
  });

  it("the login screen links to the contact form", () => {
    const source = readFileSync(
      "apps/native/src/components/AuthPanel.tsx",
      "utf8",
    );
    expect(source).toContain("openContactForm()");
    expect(source).toContain("お問い合わせ");
  });
});
