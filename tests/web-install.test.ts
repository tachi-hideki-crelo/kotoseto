import { afterEach, describe, expect, it, vi } from "vitest";
import { canInstallApp, installApp } from "../apps/web/src/lib/app-install";

function browser({
  install = vi.fn(async () => ({})) as unknown,
  platform = "macOS" as string | null,
  displayMode = "browser",
} = {}) {
  vi.stubGlobal("navigator", {
    ...(install ? { install } : {}),
    ...(platform ? { userAgentData: { platform } } : {}),
  });
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === `(display-mode: ${displayMode})`,
  }));
  return install;
}
afterEach(() => vi.unstubAllGlobals());

describe("canInstallApp", () => {
  it("offers the install in a desktop browser tab that supports it", () => {
    browser();
    expect(canInstallApp()).toBe(true);
  });
  it("does not need the browser to name its platform", () => {
    browser({ platform: null });
    expect(navigator).not.toHaveProperty("userAgentData");
    expect(canInstallApp()).toBe(true);
  });
  it("stays hidden in a browser without the API", () => {
    browser({ install: null });
    expect(canInstallApp()).toBe(false);
  });
  it("stays hidden inside the installed app's window", () => {
    for (const displayMode of ["standalone", "fullscreen", "minimal-ui"]) {
      browser({ displayMode });
      expect(canInstallApp(), displayMode).toBe(false);
    }
  });
  it("stays hidden on Android, which has its own app", () => {
    browser({ platform: "Android" });
    expect(canInstallApp()).toBe(false);
  });
});

describe("installApp", () => {
  it("installs the current site", async () => {
    const install = browser();
    await expect(installApp()).resolves.toBe(true);
    expect(install).toHaveBeenCalledExactlyOnceWith();
  });
  it("treats a cancelled dialog as a normal end", async () => {
    browser({
      install: async () => {
        throw new DOMException("cancelled", "AbortError");
      },
    });
    await expect(installApp()).resolves.toBe(false);
  });
  it("reports any other failure", async () => {
    browser({
      install: async () => {
        throw new DOMException("bad manifest", "DataError");
      },
    });
    await expect(installApp()).rejects.toMatchObject({ name: "DataError" });
  });
  it("does not pass for an install where the API is missing", async () => {
    browser({ install: null });
    await expect(installApp()).rejects.toBeInstanceOf(TypeError);
  });
  it("rejects instead of throwing when the browser throws at once", async () => {
    browser({
      install: () => {
        throw new DOMException("no gesture", "NotAllowedError");
      },
    });
    const result = installApp();
    await expect(result).rejects.toMatchObject({ name: "NotAllowedError" });
  });
});
