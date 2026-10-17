import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});
it("uses the configured local port for both browser requests and server readiness", async () => {
  vi.stubEnv("E2E_BASE_URL", undefined);
  vi.stubEnv("E2E_PORT", "048789");
  vi.resetModules();
  const { default: config } = await import("../playwright.config");
  expect(config.use?.baseURL).toBe("http://127.0.0.1:48789");
  expect(config.webServer).toMatchObject({
    url: "http://127.0.0.1:48789/api/health",
  });
});
it.each(["80", "65536", "8788/path", ""])(
  "rejects the invalid local E2E port %s",
  async (port) => {
    vi.stubEnv("E2E_BASE_URL", undefined);
    vi.stubEnv("E2E_PORT", port);
    vi.resetModules();
    await expect(import("../playwright.config")).rejects.toThrow("E2E_PORT");
  },
);
