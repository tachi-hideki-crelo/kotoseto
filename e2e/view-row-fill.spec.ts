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
  // Pictures for a person to look at: one that cannot be taken never fails
  // the test.
  if (dir)
    await page
      .locator(".views-grid")
      .screenshot({ path: `${dir}/${name}.png` })
      .catch(() => undefined);
}
async function box(page: Page, selector: string) {
  const found = await page.locator(selector).first().boundingBox();
  if (!found) throw new Error(`${selector} is missing`);
  return found;
}

// The layout before this test, read first in beforeEach: unset when even
// that failed, so there is nothing to put back.
// The tests share the tasks and layout made below, so they run one by one
// even if the config ever runs tests in parallel.
test.describe.configure({ mode: "serial" });
let original: Layout | undefined;
const taskIds: string[] = [];
// Deletes the tasks made so far. One that could not be deleted stays listed
// to be tried again; one already gone (deleted, only the answer lost) counts
// as deleted.
async function deleteTasks() {
  const ids = taskIds.splice(0);
  const deleted = await Promise.allSettled(
    ids.map(async (id) => {
      const found = await client()
        .tasks.get({ id })
        .catch((cause: unknown) => {
          if ((cause as { code?: unknown })?.code === "NOT_FOUND") return null;
          throw cause;
        });
      if (!found) return;
      const { task } = found;
      await client().tasks.delete({
        id,
        version: task.version,
        operationId: crypto.randomUUID(),
      });
    }),
  );
  deleted.forEach((result, index) => {
    const id = ids[index];
    if (result.status === "rejected" && id) taskIds.push(id);
  });
  return deleted;
}
test.beforeEach(async ({ page }) => {
  // Tasks the last test could not delete are tried again first, so they never
  // crowd this test's list; still there, this test stops here and says why.
  const left = (await deleteTasks()).find(
    (result) => result.status === "rejected",
  );
  if (left?.status === "rejected") throw left.reason;
  // A layout the last test could not put back is put back first, so this
  // test never takes its own layout for the original.
  if (original) await saveLayout(original);
  original = undefined;
  original = (await client().snapshot()).layout;
  for (let index = 0; index < 12; index++)
    taskIds.push(
      (
        await client().tasks.create({
          title: `行の高さの確認 ${index + 1}`,
          // All in one board column, which makes the board the tallest view.
          status: "todo",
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
// the other specs share this data. A task that could not be deleted, or a
// layout that could not be put back, is tried again before the next test (or
// after the last one).
test.afterEach(async () => {
  const deleted = await deleteTasks();
  const layout = original;
  const restored = await Promise.allSettled(layout ? [saveLayout(layout)] : []);
  if (restored.every((result) => result.status === "fulfilled"))
    original = undefined;
  const failed = [...deleted, ...restored].find(
    (result) => result.status === "rejected",
  );
  if (failed?.status === "rejected") throw failed.reason;
});
// What the last test left behind, tried once more for the specs after these.
test.afterAll(async () => {
  const deleted = await deleteTasks();
  const layout = original;
  const restored = await Promise.allSettled(layout ? [saveLayout(layout)] : []);
  original = undefined;
  const failed = [...deleted, ...restored].find(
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
  await expect
    .poll(async () => (await box(page, `${list} .task-table`)).height)
    .toBeGreaterThan(386 + 100);
  // Both read together, in one go, as the room may still be settling.
  await expect
    .poll(() =>
      page.locator(list).evaluate((node) => {
        const table = node.querySelector(".task-table");
        if (!table) return Number.POSITIVE_INFINITY;
        return Math.abs(
          node.getBoundingClientRect().bottom -
            table.getBoundingClientRect().bottom,
        );
      }),
    )
    .toBeLessThan(3);
  // The lists of a panel always sit in one row (the room is counted once in
  // its height): a board's columns share one top.
  expect(
    await page.locator(".views-grid > .view-panel").evaluateAll((nodes) =>
      Math.max(
        0,
        ...nodes.map((node) => {
          const tops = [...node.querySelectorAll("[data-view-fill]")].map(
            (area) => area.getBoundingClientRect().top,
          );
          return tops.length ? Math.max(...tops) - Math.min(...tops) : 0;
        }),
      ),
    ),
  ).toBeLessThan(1);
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

test("views sharing a row stay even and settle at other widths", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.goto("/");
  const list = '[data-view-id="view-list"]';
  await expect(
    page.locator(`${list} .task-row`).filter({ hasText: "行の高さの確認" }),
  ).toHaveCount(12, { timeout: 10_000 });
  // The views' heights by row, grouped as the page groups them: from the
  // top down, one starting less than 2px below the one before shares its row.
  const rows = async () => {
    const panels = await page
      .locator(".views-grid > .view-panel")
      .evaluateAll((nodes) =>
        nodes.map((node) => {
          const rect = node.getBoundingClientRect();
          return { top: rect.top, height: rect.height };
        }),
      );
    const grouped: number[][] = [];
    let last = Number.NEGATIVE_INFINITY;
    for (const panel of panels.sort((a, b) => a.top - b.top)) {
      if (panel.top - last >= 2) grouped.push([]);
      grouped.at(-1)?.push(panel.height);
      last = panel.top;
    }
    return grouped.filter((heights) => heights.length > 1);
  };
  // The tallest gap between heights of views that share a row.
  const unevenRows = async () =>
    Math.max(
      0,
      ...(await rows()).map(
        (heights) => Math.max(...heights) - Math.min(...heights),
      ),
    );
  const sharedRows = async () => (await rows()).length;
  const fills = () =>
    page
      .locator(".views-grid > .view-panel")
      .evaluateAll((nodes) =>
        nodes.map((node) =>
          (node as HTMLElement).style.getPropertyValue("--view-fill"),
        ),
      );
  // From 1600px (three across): 1300px, still three across but narrower;
  // 1000px, two across with the calendar alone below; then 1600px again.
  for (const width of [1300, 1000, 1600]) {
    await page.setViewportSize({ width, height: 1000 });
    await expect.poll(sharedRows).toBeGreaterThan(0);
    await expect.poll(unevenRows).toBeLessThanOrEqual(1);
    // Stretched views always look even: wait for the list (the shortest,
    // with tasks past its own limit) to be given its room for this width,
    // reaching down to its panel's bottom.
    await expect
      .poll(async () => {
        const panel = await box(page, list);
        const table = await box(page, `${list} .task-table`);
        return Math.abs(panel.y + panel.height - (table.y + table.height));
      })
      .toBeLessThan(3);
    const settled = await fills();
    for (let check = 0; check < 5; check++) {
      await page.waitForTimeout(100);
      expect(await fills()).toEqual(settled);
    }
  }
});

test("a view alone in its row keeps its own height", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto("/");
  const list = '[data-view-id="view-list"]';
  await expect(
    page.locator(`${list} .task-row`).filter({ hasText: "行の高さの確認" }),
  ).toHaveCount(12, { timeout: 10_000 });
  // No room is ever given, frame after frame.
  for (let check = 0; check < 5; check++) {
    await page.waitForTimeout(100);
    expect(
      await page
        .locator(".views-grid > .view-panel")
        .evaluateAll((nodes) =>
          nodes.map((node) =>
            (node as HTMLElement).style.getPropertyValue("--view-fill"),
          ),
        ),
    ).toEqual(["", "", ""]);
  }
  expect(
    Math.round((await box(page, `${list} .task-table`)).height),
  ).toBeLessThanOrEqual(386);
  await shot(page, "row-fill-narrow");
});
