import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import {
  type CDPSession,
  expect,
  type Locator,
  type Page,
  test,
} from "@playwright/test";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import { DEFAULT_LAYOUT, type Layout } from "../packages/shared/src/index";

test.use({
  viewport: { width: 390, height: 844 },
  hasTouch: true,
  isMobile: true,
});

const ids = ["touch-a", "touch-b", "touch-c", "touch-d"];
let original: Layout, projectId: string;
function client(): AppRouterClient {
  return createORPCClient(
    new RPCLink({
      url: `${test.info().project.use.baseURL}/api/rpc`,
      fetch: (request, init) => {
        const input = new Request(request, init);
        input.headers.set("Cookie", "taskroom_dev=demo-owner");
        return fetch(input);
      },
    }),
  );
}
async function saveLayout(layout: Layout) {
  const snapshot = await client().snapshot();
  await client().layout.save({
    workspaceId: "workspace-main",
    version: snapshot.layoutVersion,
    layout,
    operationId: crypto.randomUUID(),
  });
}
async function order(page: Page) {
  return page
    .locator(".views-grid > .view-panel")
    .evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("data-view-id")),
    );
}
async function point(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("Missing touch bounds");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
async function touch(
  session: CDPSession,
  type: "touchStart" | "touchMove" | "touchEnd" | "touchCancel",
  position?: { x: number; y: number },
) {
  await session.send("Input.dispatchTouchEvent", {
    type,
    touchPoints: position ? [{ ...position, id: 1 }] : [],
  });
}
async function alignFirstPanel(page: Page) {
  await page
    .locator(".views-grid > .view-panel")
    .first()
    .evaluate((node) => {
      window.scrollTo(
        0,
        node.getBoundingClientRect().top + window.scrollY - 110,
      );
    });
}
async function longPress(page: Page, source: Locator) {
  const session = await page.context().newCDPSession(page);
  const start = await point(source);
  await touch(session, "touchStart", start);
  await page.waitForTimeout(120);
  await expect(page.locator(".view-drag-preview")).toHaveCount(0);
  await expect(page.locator(".view-drag-preview")).toBeVisible();
  return { session, start };
}
async function moveTo(
  session: CDPSession,
  start: { x: number; y: number },
  end: { x: number; y: number },
) {
  for (let step = 1; step <= 8; step++)
    await touch(session, "touchMove", {
      x: start.x + ((end.x - start.x) * step) / 8,
      y: start.y + ((end.y - start.y) * step) / 8,
    });
}

test.beforeEach(async ({ page }) => {
  original = (await client().snapshot()).layout;
  projectId = (
    await client().projects.create({
      workspaceId: "workspace-main",
      name: "タッチ操作の確認用プロジェクト",
      color: "#6686b0",
      operationId: crypto.randomUUID(),
    })
  ).id;
  await saveLayout({
    ...DEFAULT_LAYOUT,
    views: ids.map((id, index) => ({
      ...DEFAULT_LAYOUT.views[0],
      id,
      title: `一覧 ${index + 1}`,
      width: 3,
    })),
  });
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: "demo-owner",
      url: test.info().project.use.baseURL ?? "http://127.0.0.1:8788",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.goto(`/?project=${projectId}`);
  await expect.poll(() => order(page)).toEqual(ids);
  await alignFirstPanel(page);
});
test.afterEach(async () => {
  await saveLayout(original);
});

for (const selector of [".panel-header h2", ".panel-grip"]) {
  test(`a swipe starting on ${selector} scrolls without moving or saving views`, async ({
    page,
  }) => {
    const before = (await client().snapshot()).layoutVersion;
    const scrollBefore = await page.evaluate(() => window.scrollY);
    const source = page.locator('[data-view-id="touch-c"]').locator(selector);
    const start = await point(source);
    const session = await page.context().newCDPSession(page);
    await touch(session, "touchStart", start);
    for (let step = 1; step <= 8; step++) {
      await touch(session, "touchMove", {
        x: start.x,
        y: start.y - step * 22,
      });
      await page.waitForTimeout(15);
      await expect(page.locator(".view-drag-preview")).toHaveCount(0);
    }
    await touch(session, "touchEnd");
    await session.detach();
    // A cancelled activation must stay cancelled after the long-press delay.
    await page.waitForTimeout(400);
    await expect
      .poll(() => page.evaluate(() => window.scrollY))
      .toBeGreaterThan(scrollBefore + 40);
    await expect.poll(() => order(page)).toEqual(ids);
    expect((await client().snapshot()).layoutVersion).toBe(before);
  });
}

test("long-pressing the title moves the view among the others while held, and letting go persists it", async ({
  page,
}) => {
  const source = page.locator('[data-view-id="touch-a"]');
  const target = page.locator('[data-view-id="touch-c"]');
  let gesture = await longPress(page, source.locator(".panel-header h2"));
  let box = await target.boundingBox();
  if (!box) throw new Error("Missing destination");
  await moveTo(gesture.session, gesture.start, {
    x: box.x + box.width / 2,
    y: box.y + 20,
  });
  await expect
    .poll(() => order(page))
    .toEqual([ids[1], ids[0], ids[2], ids[3]]);
  await expect(page.locator(".view-drag-preview")).toContainText(
    "離すと、この位置に決まります",
  );
  await touch(gesture.session, "touchEnd");
  await gesture.session.detach();
  await expect
    .poll(() => order(page))
    .toEqual([ids[1], ids[0], ids[2], ids[3]]);
  await expect(page.locator(".views-grid")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  expect(
    (await client().snapshot()).layout.views.map((view) => view.id),
  ).toEqual([ids[1], ids[0], ids[2], ids[3]]);
  await page.reload();
  await expect
    .poll(() => order(page))
    .toEqual([ids[1], ids[0], ids[2], ids[3]]);
  await alignFirstPanel(page);
  gesture = await longPress(page, source.locator(".panel-grip"));
  box = await target.boundingBox();
  if (!box) throw new Error("Missing destination");
  await moveTo(gesture.session, gesture.start, {
    x: box.x + box.width / 2,
    y: box.y + box.height - 20,
  });
  await expect
    .poll(() => order(page))
    .toEqual([ids[1], ids[2], ids[0], ids[3]]);
  await page.screenshot({
    path: "output/web-view-touch/2026-10-16/long-press.png",
  });
  await touch(gesture.session, "touchEnd");
  await gesture.session.detach();
  await expect
    .poll(() => order(page))
    .toEqual([ids[1], ids[2], ids[0], ids[3]]);
  await expect(page.locator(".views-grid")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  await page.reload();
  await expect
    .poll(() => order(page))
    .toEqual([ids[1], ids[2], ids[0], ids[3]]);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("a second finger mid-drag puts the views back at once, and letting go saves nothing", async ({
  page,
}) => {
  const before = (await client().snapshot()).layoutVersion;
  const source = page.locator('[data-view-id="touch-a"]');
  const target = page.locator('[data-view-id="touch-c"]');
  const gesture = await longPress(page, source.locator(".panel-header h2"));
  const box = await target.boundingBox();
  if (!box) throw new Error("Missing destination");
  const end = { x: box.x + box.width / 2, y: box.y + 20 };
  await moveTo(gesture.session, gesture.start, end);
  await expect
    .poll(() => order(page))
    .toEqual([ids[1], ids[0], ids[2], ids[3]]);
  // A second finger touches down while the first still holds the view.
  const second = { x: 40, y: 200 };
  await gesture.session.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [
      { ...end, id: 1 },
      { ...second, id: 2 },
    ],
  });
  await expect.poll(() => order(page)).toEqual(ids);
  await expect(page.locator(".view-drag-preview")).toContainText(
    "いまは並び替えできません",
  );
  // Moving on does not bring the reorder back.
  await gesture.session.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [
      { x: end.x, y: end.y + 60, id: 1 },
      { ...second, id: 2 },
    ],
  });
  await page.waitForTimeout(200);
  expect(await order(page)).toEqual(ids);
  await touch(gesture.session, "touchEnd");
  await gesture.session.detach();
  await expect(page.locator(".view-drag-preview")).toHaveCount(0);
  await expect.poll(() => order(page)).toEqual(ids);
  expect((await client().snapshot()).layoutVersion).toBe(before);
});

test("short taps and cancelled long presses do not save, and the settings button stays usable", async ({
  page,
}) => {
  const before = (await client().snapshot()).layoutVersion;
  const source = page.locator('[data-view-id="touch-a"]');
  await source.locator(".panel-header h2").tap();
  await page.waitForTimeout(400);
  await expect(page.locator(".view-drag-preview")).toHaveCount(0);
  const gesture = await longPress(page, source.locator(".panel-header h2"));
  await touch(gesture.session, "touchCancel");
  await gesture.session.detach();
  await expect(page.locator(".view-drag-preview")).toHaveCount(0);
  await expect.poll(() => order(page)).toEqual(ids);
  expect((await client().snapshot()).layoutVersion).toBe(before);
  await source
    .getByRole("button", { name: "一覧 1の表示設定", exact: true })
    .tap();
  await expect(
    page.getByRole("dialog", { name: "ビューの設定", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".view-drag-preview")).toHaveCount(0);
  await page.keyboard.press("Escape");
});

test.describe("desktop mouse input", () => {
  test.use({
    viewport: { width: 1440, height: 1000 },
    hasTouch: false,
    isMobile: false,
  });

  test("non-primary mouse buttons do not start moving or saving views", async ({
    page,
  }) => {
    const before = (await client().snapshot()).layoutVersion;
    const start = await point(
      page.locator('[data-view-id="touch-a"] .panel-header h2'),
    );
    for (const button of ["middle", "right"] as const) {
      await page.mouse.move(start.x, start.y);
      await page.mouse.down({ button });
      await page.mouse.move(start.x + 30, start.y + 20, { steps: 3 });
      await expect(page.locator(".view-drag-preview")).toHaveCount(0);
      await page.mouse.up({ button });
      await page.keyboard.press("Escape");
    }
    await expect.poll(() => order(page)).toEqual(ids);
    expect((await client().snapshot()).layoutVersion).toBe(before);
  });
});
