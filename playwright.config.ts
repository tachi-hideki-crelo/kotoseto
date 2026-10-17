import { defineConfig } from "@playwright/test";

const port = process.env.E2E_PORT ?? "8788";
if (
  !process.env.E2E_BASE_URL &&
  (!/^\d+$/.test(port) || Number(port) < 1024 || Number(port) > 65535)
)
  throw new Error("E2E_PORT must be a local unprivileged port");
const baseURL = process.env.E2E_BASE_URL || `http://127.0.0.1:${Number(port)}`;
export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 45000,
  expect: { timeout: 10000 },
  use: {
    baseURL,
    channel: "chrome",
    viewport: { width: 1440, height: 1000 },
    colorScheme: "light",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : {
        command: "bun scripts/e2e-server.ts",
        url: `${baseURL}/api/health`,
        reuseExistingServer: false,
        timeout: 60000,
      },
  reporter: [["list"], ["html", { open: "never" }]],
});
