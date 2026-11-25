import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { expect, type Page, test } from "@playwright/test";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import { DEFAULT_LAYOUT, type Layout } from "../packages/shared/src/index";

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
async function shot(page: Page, name: string) {
  const dir = process.env.E2E_SHOTS;
  if (dir)
    await page
      .locator(".views-grid")
      .screenshot({ path: `${dir}/${name}.png` });
}
async function box(page: Page, selector: string) {
  const found = await page.locator(selector).first().boundingBox();
  if (!found) throw new Error(`${selector} is missing`);
  return found;
}

// The layout before this test, read first in beforeEach: unset when even
// that failed, so there is nothing to put back.
let original: Layout | undefined;
const taskIds: string[] = [];
test.beforeEach(async ({ page }) => {
  original = undefined;
  original = (await client().snapshot()).layout;
  for (let index = 0; index < 12; index++)
    taskIds.push(
      (
        await client().tasks.create({
          title: `行の高さの確認 ${index + 1}`,
          projectId: "project-web",
          assigneeId: "demo-owner",
          operationId: crypto.randomUUID(),
        })
      ).id,
    );
  const list = DEFAULT_LAYOUT.views[0];
  await saveLayout({
    ...DEFAULT_LAYOUT,
    theme: "light",
    views: [
      { ...list, width: 1 },
      { ...list, id: "view-board", title: "ボード", type: "board", width: 1 },
      { ...DEFAULT_LAYOUT.views[1], width: 1 },
    ],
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
  await page.clock.install({ time: new Date("2026-11-10T03:00:00Z") });
});
// Every task is deleted and the layout put back, even when one step fails:
// the other specs share this data.
test.afterEach(async () => {
  const results = await Promise.allSettled([
    ...taskIds.splice(0).map(async (id) => {
      const { task } = await client().tasks.get({ id });
      await client().tasks.delete({
        id,
        version: task.version,
        operationId: crypto.randomUUID(),
      });
    }),
  ]);
  const layout = original;
  original = undefined;
  const restored = await Promise.allSettled(layout ? [saveLayout(layout)] : []);
  const failed = [...results, ...restored].find(
    (result) => result.status === "rejected",
  );
  if (failed?.status === "rejected") throw failed.reason;
});

test("views in a row share its height, and a shorter list shows more tasks at the same height each", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto("/");
  const list = '[data-view-id="view-list"]';
  await expect(
    page.locator(`${list} .task-row`).filter({ hasText: "行の高さの確認" }),
  ).toHaveCount(12, { timeout: 10_000 });
  await expect
    .poll(async () => {
      const heights = await page
        .locator(".views-grid > .view-panel")
        .evaluateAll((nodes) =>
          nodes.map((node) => Math.round(node.getBoundingClientRect().height)),
        );
      return Math.max(...heights) - Math.min(...heights);
    })
    .toBeLessThanOrEqual(1);
  // The list grew past its own limit to the row's height: more tasks show,
  // and its bottom meets the panel's.
  const panel = await box(page, list);
  await expect
    .poll(async () => (await box(page, `${list} .task-table`)).height)
    .toBeGreaterThan(386 + 100);
  const table = await box(page, `${list} .task-table`);
  expect(panel.y + panel.height - (table.y + table.height)).toBeLessThan(3);
  // Every task keeps one height.
  const rows = await page
    .locator(`${list} .task-row`)
    .filter({ hasText: "行の高さの確認" })
    .evaluateAll((nodes) =>
      nodes.map((node) => Math.round(node.getBoundingClientRect().height)),
    );
  expect(new Set(rows).size).toBe(1);
  // Settled: the room given stays the same frame after frame.
  const fills = () =>
    page
      .locator(".views-grid > .view-panel")
      .evaluateAll((nodes) =>
        nodes.map((node) =>
          (node as HTMLElement).style.getPropertyValue("--view-fill"),
        ),
      );
  const settled = await fills();
  for (let check = 0; check < 5; check++) {
    await page.waitForTimeout(100);
    expect(await fills()).toEqual(settled);
  }
  await shot(page, "row-fill-wide");
});

test("a view alone in its row keeps its own height", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto("/");
  const list = '[data-view-id="view-list"]';
  await expect(
    page.locator(`${list} .task-row`).filter({ hasText: "行の高さの確認" }),
  ).toHaveCount(12, { timeout: 10_000 });
  await page.waitForTimeout(300);
  expect(
    await page
      .locator(".views-grid > .view-panel")
      .evaluateAll((nodes) =>
        nodes.map((node) =>
          (node as HTMLElement).style.getPropertyValue("--view-fill"),
        ),
      ),
  ).toEqual(["", "", ""]);
  expect(
    Math.round((await box(page, `${list} .task-table`)).height),
  ).toBeLessThanOrEqual(386);
  await shot(page, "row-fill-narrow");
});
