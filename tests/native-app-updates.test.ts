import { beforeEach, expect, it, vi } from "vitest";
import { validCalendarDate } from "../apps/native/src/lib/calendar-route";
import { parseNativeRelease } from "../packages/api/src/native-release";

const release = {
  version: "0.1.4",
  versionCode: 5,
  packageName: "dev.crelo.kotoseto",
  downloadUrl: "https://expo.dev/artifacts/eas/test-only.apk",
  sha256: "a".repeat(64),
  notes: "更新内容",
} as const;
const fake = vi.hoisted(() => ({
  installedVersion: vi.fn(async () => ({ version: "0.1.3", versionCode: 4 })),
  installUpdate: vi.fn(async (_json: string) => "installer_opened"),
  fetch: vi.fn(),
}));
vi.mock("expo", () => ({ requireOptionalNativeModule: () => fake }));
vi.mock("expo-constants", () => ({
  default: { expoConfig: { version: "9.9.9" } },
}));
vi.mock("../apps/native/src/lib/auth", () => ({
  API_ORIGIN: "https://taskroom.crelo1119.workers.dev",
}));

beforeEach(() => {
  fake.installedVersion.mockResolvedValue({ version: "0.1.3", versionCode: 4 });
  fake.fetch.mockReset();
  fake.installUpdate.mockClear();
  vi.stubGlobal("fetch", fake.fetch);
});
it("accepts only the expected app, HTTPS public EAS artifacts and verified checksums", () => {
  expect(parseNativeRelease(JSON.stringify(release))).toEqual(release);
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  for (const patch of [
    { packageName: "other.app" },
    { downloadUrl: "http://expo.dev/artifacts/eas/test.apk" },
    { downloadUrl: "https://expo.dev.evil.test/artifacts/eas/test.apk" },
    { downloadUrl: "https://expo.dev/artifacts/eas/test.apk?token=secret" },
    { sha256: "not-a-hash" },
    { versionCode: -1 },
  ])
    expect(
      parseNativeRelease(JSON.stringify({ ...release, ...patch })),
    ).toBeNull();
  expect(parseNativeRelease("invalid-json")).toBeNull();
  expect(parseNativeRelease(undefined)).toBeNull();
  expect(error.mock.calls.flat().join(" ")).not.toContain("secret");
  error.mockRestore();
});
it("offers only a newer version and never sends authentication to the public release endpoint", async () => {
  const { checkAppUpdate } = await import("../apps/native/src/lib/app-updates");
  fake.fetch.mockResolvedValueOnce(Response.json({ release }));
  await expect(checkAppUpdate()).resolves.toEqual({
    installed: "0.1.3",
    release,
  });
  expect(fake.fetch.mock.calls[0][1]).toMatchObject({ credentials: "omit" });
  expect(fake.fetch.mock.calls[0][0]).toBe(
    "https://taskroom.crelo1119.workers.dev/api/native/release?v=3",
  );
  expect(fake.fetch.mock.calls[0][1].headers).toBeUndefined();
  fake.fetch.mockResolvedValueOnce(
    Response.json({ release: { ...release, versionCode: 4 } }),
  );
  await expect(checkAppUpdate()).resolves.toMatchObject({ release: null });
  fake.fetch.mockResolvedValueOnce(
    Response.json({
      release: { ...release, downloadUrl: "https://evil.test/x.apk" },
    }),
  );
  await expect(checkAppUpdate()).rejects.toThrow("確認できません");
  fake.fetch.mockResolvedValueOnce(
    new Response("Unavailable", { status: 503 }),
  );
  await expect(checkAppUpdate()).rejects.toThrow("取得できません");
});
it("shows the APK's installed version in settings even when bundled config or the latest release differs", async () => {
  const { installedAppVersion } = await import(
    "../apps/native/src/lib/app-updates"
  );
  await expect(installedAppVersion()).resolves.toEqual({
    version: "0.1.3",
    versionCode: 4,
  });
  expect(fake.fetch).not.toHaveBeenCalled();
});

it("accepts only the dedicated service download with matching version and checksum", () => {
  const direct = {
    ...release,
    downloadUrl: `https://taskroom.crelo1119.workers.dev/api/native/apk/${release.version}/${release.sha256}.apk`,
  };
  expect(parseNativeRelease(JSON.stringify(direct))).toEqual(direct);
  const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
  for (const url of [
    `${direct.downloadUrl}?token=secret`,
    `${direct.downloadUrl}#extra`,
    direct.downloadUrl.replace(
      "taskroom.crelo1119.workers.dev",
      "other.workers.dev",
    ),
    direct.downloadUrl.replace("0.1.4", "0.1.5"),
    direct.downloadUrl.replace(release.sha256, "b".repeat(64)),
    direct.downloadUrl.replace("/api/native/apk/", "/api/files/"),
  ])
    expect(
      parseNativeRelease(JSON.stringify({ ...direct, downloadUrl: url })),
    ).toBeNull();
  expect(error.mock.calls.flat().join(" ")).not.toContain("secret");
  error.mockRestore();
});
it("checks direct downloads for both the latest installed APK and a newer available APK", async () => {
  const { checkAppUpdate, installAppUpdate } = await import(
    "../apps/native/src/lib/app-updates"
  );
  const direct = {
    ...release,
    version: "0.1.23",
    versionCode: 24,
    downloadUrl: `https://taskroom.crelo1119.workers.dev/api/native/apk/0.1.23/${release.sha256}.apk`,
  };
  fake.installedVersion.mockResolvedValue({
    version: "0.1.23",
    versionCode: 24,
  });
  fake.fetch.mockResolvedValueOnce(Response.json({ release: direct }));
  await expect(checkAppUpdate()).resolves.toEqual({
    installed: "0.1.23",
    release: null,
  });
  fake.installedVersion.mockResolvedValue({
    version: "0.1.22",
    versionCode: 23,
  });
  fake.fetch.mockResolvedValueOnce(Response.json({ release: direct }));
  await expect(checkAppUpdate()).resolves.toEqual({
    installed: "0.1.22",
    release: direct,
  });
  await expect(installAppUpdate(direct)).resolves.toBe("installer_opened");
  expect(JSON.parse(fake.installUpdate.mock.calls[0][0])).toEqual(direct);
  fake.fetch.mockResolvedValueOnce(Response.json({ release: null }));
  await expect(checkAppUpdate()).resolves.toEqual({
    installed: "0.1.22",
    release: null,
  });
  fake.fetch.mockResolvedValueOnce(
    Response.json({ release: { ...direct, sha256: "b".repeat(64) } }),
  );
  await expect(checkAppUpdate()).rejects.toThrow("確認できません");
});
it("passes verified release data to the Android installer and propagates failure", async () => {
  const { installAppUpdate } = await import(
    "../apps/native/src/lib/app-updates"
  );
  await expect(
    installAppUpdate(release as Parameters<typeof installAppUpdate>[0]),
  ).resolves.toBe("installer_opened");
  expect(JSON.parse(fake.installUpdate.mock.calls[0][0])).toEqual(release);
  fake.installUpdate.mockRejectedValueOnce(new Error("署名を確認できません"));
  await expect(
    installAppUpdate(release as Parameters<typeof installAppUpdate>[0]),
  ).rejects.toThrow("署名");
});
it("accepts leap days and rejects malformed or impossible widget deep-link dates without crashing", () => {
  expect(validCalendarDate("2028-02-29")).toBe(true);
  expect(validCalendarDate("2026-12-31")).toBe(true);
  for (const day of [
    "2026-02-29",
    "2026-11-31",
    "2026-10-00",
    "2026-10-99",
    "../../",
    "2026-01-01&slot=5",
    "",
  ])
    expect(validCalendarDate(day)).toBe(false);
});

it("shows a safe Japanese update error without exposing the native exception or signed download URL", async () => {
  const { appUpdateErrorMessage } = await import(
    "../apps/native/src/lib/app-updates"
  );
  expect(
    appUpdateErrorMessage(
      new Error(
        "Call to function 'KotosetoGlance.installUpdate' has been rejected. Caused by: java.lang.IllegalArgumentException: 更新ファイルの配信先を確認できませんでした https://storage.googleapis.com/file?X-Goog-Signature=secret",
      ),
    ),
  ).toBe("更新ファイルの配信先を確認できませんでした。");
  expect(
    appUpdateErrorMessage(
      new Error("java.lang.IllegalArgumentException: Failed requirement."),
    ),
  ).toBe(
    "アプリを更新できませんでした。通信状況を確認して、もう一度お試しください。",
  );
  expect(appUpdateErrorMessage(null)).toBe(
    "アプリを更新できませんでした。通信状況を確認して、もう一度お試しください。",
  );
  expect(
    appUpdateErrorMessage(
      new Error("Caused by: 更新ファイルの署名を確認できませんでした"),
    ),
  ).toBe("更新ファイルの署名を確認できませんでした。");
});
