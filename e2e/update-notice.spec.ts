import type { Socket } from "node:net";
import { resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { type PreviewServer, preview } from "vite";

// Serve the real production build on a dedicated loopback origin. The fixture
// worker bypasses HTTP cache so every update is a deterministic browser install.
let server: PreviewServer;
let origin: string;
let workerScript: string;
const connections = new Set<Socket>();
function worker(version: string) {
  return `// Local update-notice fixture ${version}
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting();
});`;
}
test.beforeAll(async () => {
  const apiOrigin = new URL(test.info().project.use.baseURL as string);
  expect(apiOrigin.hostname).toBe("127.0.0.1");
  server = await preview({
    configFile: false,
    root: resolve("apps/web"),
    plugins: [
      {
        name: "local-update-notice-worker",
        configurePreviewServer(previewServer) {
          previewServer.middlewares.use((request, response, next) => {
            if (request.url !== "/sw.js") return next();
            response.writeHead(200, {
              "Content-Type": "application/javascript",
              "Cache-Control": "no-store",
            });
            response.end(workerScript);
          });
        },
      },
    ],
    preview: {
      host: "127.0.0.1",
      port: 0,
      proxy: {
        "/api": {
          target: apiOrigin.origin,
          configure(proxy) {
            proxy.on("proxyReq", (request) => {
              request.removeHeader("origin");
              request.removeHeader("sec-fetch-site");
            });
          },
        },
      },
    },
  });
  const address = server.httpServer.address();
  server.httpServer.on("connection", (socket) => {
    connections.add(socket);
    socket.once("close", () => connections.delete(socket));
  });
  if (!address || typeof address === "string")
    throw new Error("Missing local preview address");
  origin = `http://127.0.0.1:${address.port}`;
});
test.afterAll(async () => {
  if (server)
    await new Promise<void>((resolve, reject) => {
      server.httpServer.close((error) => (error ? reject(error) : resolve()));
      for (const socket of connections) socket.destroy();
    });
});
test.beforeEach(() => {
  workerScript = worker(crypto.randomUUID());
});
test.afterEach(async ({ page }) => {
  if (!page.isClosed())
    await page.evaluate(async () => {
      for (const registration of await navigator.serviceWorker.getRegistrations())
        await registration.unregister();
    });
});

async function showUpdate(page: Page) {
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: "demo-owner",
      url: origin,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.goto(origin);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
    if (!navigator.serviceWorker.controller)
      await new Promise<void>((resolve) =>
        navigator.serviceWorker.addEventListener(
          "controllerchange",
          () => resolve(),
          {
            once: true,
          },
        ),
      );
  });
  workerScript = worker(crypto.randomUUID());
  await page.evaluate(async () => {
    await (await navigator.serviceWorker.ready).update();
  });
  await expect
    .poll(() =>
      page.evaluate(
        async () => (await navigator.serviceWorker.ready).waiting?.state,
      ),
    )
    .toBe("installed");
  await expect(page.locator(".pwa-update")).toBeVisible();
}

test("mobile update notice keeps horizontal readable text and both actions within the viewport", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await showUpdate(page);
  const notice = page.locator(".pwa-update");
  const text = notice.locator(":scope > span");
  for (const width of [320, 360, 390, 768, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    const box = await notice.boundingBox();
    const textBox = await text.boundingBox();
    expect(box).not.toBeNull();
    expect(textBox?.width).toBeGreaterThan(180);
    expect(textBox?.height).toBeLessThan(60);
    expect(box?.x).toBeGreaterThanOrEqual(0);
    expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(width);
    await expect(text).toHaveCSS("writing-mode", "horizontal-tb");
    for (const name of ["更新する", "あとで"])
      await expect(
        notice.getByRole("button", { name, exact: true }),
      ).toBeInViewport();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: "output/mobile-chat-keyboard/2026-10-17/web-update-mobile.png",
    fullPage: true,
  });
  await notice.screenshot({
    path: "output/mobile-chat-keyboard/2026-10-17/web-update-notice.png",
  });
  await notice.getByRole("button", { name: "あとで", exact: true }).click();
  await expect(notice).toHaveCount(0);
  // Deferring keeps the waiting worker intact; reopening the app offers it again.
  await page.reload();
  await expect(notice).toBeVisible();
  const button = page
    .locator(".pwa-update")
    .getByRole("button", { name: "更新する", exact: true });
  page.once("dialog", (dialog) => dialog.dismiss());
  await button.click();
  await expect(button).toBeVisible();
  expect(
    await page.evaluate(async () =>
      Boolean((await navigator.serviceWorker.ready).waiting),
    ),
  ).toBe(true);
  page.once("dialog", (dialog) => dialog.accept());
  await Promise.all([page.waitForEvent("load"), button.click()]);
  await expect(page.locator(".pwa-update")).toHaveCount(0);
});

test("the update notice stays hidden on the login screen and appears after login", async ({
  page,
}) => {
  await showUpdate(page);
  // Pretend the session ended: the app falls back to the login screen.
  await page.route("**/api/rpc/**", (route) =>
    route.fulfill({
      status: 401,
      contentType: "application/json",
      body: JSON.stringify({
        json: {
          code: "UNAUTHORIZED",
          status: 401,
          message: "ログインしてください",
        },
      }),
    }),
  );
  await page.reload();
  await expect(page.locator(".auth-panel")).toBeVisible();
  await expect(page.locator(".pwa-update")).toHaveCount(0);
  await page.unroute("**/api/rpc/**");
  await page.reload();
  await expect(page.locator(".pwa-update")).toBeVisible();
});
