import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { expect, type Page, test } from "@playwright/test";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import {
  DEFAULT_LAYOUT,
  type Layout,
  type ViewConfig,
} from "../packages/shared/src/index";

const screenshots = "output/list-narrow-panel/2026-10-28";
const title = "広い画面で2列に並べても読めるタスク名";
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
let projectId: string, original: Layout, created: string[];
async function saveLayout(layout: Layout) {
  const snapshot = await client().snapshot();
  await client().layout.save({
    workspaceId: "workspace-main",
    version: snapshot.layoutVersion,
    layout,
    operationId: crypto.randomUUID(),
  });
}
async function open(page: Page, width: ViewConfig["width"]) {
  await saveLayout({
    ...DEFAULT_LAYOUT,
    theme: "light",
    views: [
      {
        ...DEFAULT_LAYOUT.views[0],
        id: "narrow-list",
        title: "タスク",
        width,
      },
      {
        ...DEFAULT_LAYOUT.views[0],
        id: "other-list",
        title: "別の一覧",
        width: 1,
      },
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
  await page.goto(`/?project=${projectId}`);
  const view = page.locator('[data-view-id="narrow-list"]');
  const row = view.locator(".task-row").filter({ hasText: title });
  await expect(row).toBeVisible();
  return { view, row };
}
test.beforeAll(async () => {
  projectId = (
    await client().projects.create({
      workspaceId: "workspace-main",
      name: "狭い一覧の表示確認",
      color: "#9580cf",
      operationId: crypto.randomUUID(),
    })
  ).id;
});
test.beforeEach(async () => {
  original = (await client().snapshot()).layout;
  created = [];
  const task = await client().tasks.create({
    projectId,
    title,
    status: "todo",
    priority: "high",
    assigneeId: "demo-owner",
    dueDate: "2026-10-29",
    attachmentIds: [],
    operationId: crypto.randomUUID(),
  });
  created.push(task.id);
});
test.afterEach(async () => {
  try {
    for (const id of created) {
      const { task } = await client().tasks.get({ id });
      await client().tasks.delete({
        id,
        version: task.version,
        operationId: crypto.randomUUID(),
      });
    }
  } finally {
    await saveLayout(original);
  }
});
test.afterAll(async () => {
  await client().projects.delete({
    id: projectId,
    operationId: crypto.randomUUID(),
  });
});

test("a narrow list panel on a wide screen stacks the row so the title keeps its width", async ({
  page,
}) => {
  // Wider than the phone breakpoint, so two panels sit side by side.
  await page.setViewportSize({ width: 800, height: 1000 });
  const { view, row } = await open(page, 1);
  const panel = await view.boundingBox();
  expect(panel?.width).toBeLessThan(480);
  await expect(view.locator(".table-head")).toBeHidden();
  // Measure the cell, not the text: the title button shrinks to its text, whose
  // width depends on the installed fonts.
  const name = await row.locator(".task-name-cell").boundingBox();
  const priority = await row.locator(".priority").boundingBox();
  // The title cell spans the row and the metadata moves to a line below it.
  expect(name?.width).toBeGreaterThan((panel?.width ?? 0) * 0.8);
  expect(priority?.y).toBeGreaterThan((name?.y ?? 0) + (name?.height ?? 0));
  await page.screenshot({ path: `${screenshots}/narrow-panel.png` });
});

test("a wide list panel keeps the column layout", async ({ page }) => {
  const { view, row } = await open(page, 3);
  await expect(view.locator(".table-head")).toBeVisible();
  const name = await row.locator(".task-name > span").first().boundingBox();
  const priority = await row.locator(".priority").boundingBox();
  expect(priority?.x).toBeGreaterThan((name?.x ?? 0) + (name?.width ?? 0));
  await page.screenshot({ path: `${screenshots}/wide-panel.png` });
});
