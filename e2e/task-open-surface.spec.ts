import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import {
  DEFAULT_LAYOUT,
  type Layout,
  type TaskFields,
  type ViewConfig,
} from "../packages/shared/src/index";

const date = "2026-10-20";
const title = "名前以外から開くタスク";
const description = "期限や担当者、説明や余白から詳細を開けます";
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
async function create(fields: Partial<TaskFields> = {}) {
  const task = await client().tasks.create({
    projectId,
    title,
    description,
    status: "todo",
    priority: "high",
    assigneeId: "demo-owner",
    dueDate: date,
    attachmentIds: [],
    ...fields,
    operationId: crypto.randomUUID(),
  });
  created.push(task.id);
  return task.id;
}
async function login(page: Page, type: ViewConfig["type"], calendar = false) {
  await saveLayout({
    ...DEFAULT_LAYOUT,
    theme: "light",
    views: [
      {
        ...DEFAULT_LAYOUT.views[0],
        id: "surface-test",
        title: "タスク",
        type,
        width: calendar ? 1 : 3,
      },
      ...(calendar ? [{ ...DEFAULT_LAYOUT.views[1], width: 2 as const }] : []),
    ],
  });
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: "demo-owner",
      url: test.info().project.use.baseURL ?? "http://127.0.0.1:8822",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.goto(`/?project=${projectId}`);
  return page.locator('[data-view-id="surface-test"]');
}
// Click the actual rendered coordinates: static text is intentionally covered by
// the existing detail button's expanded hit area, just as it is for a real user.
async function point(locator: Locator, padding = false) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  if (!box) throw new Error("Task coordinates missing");
  return padding
    ? { x: box.x + box.width - 18, y: box.y + box.height - 5 }
    : { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
async function click(page: Page, locator: Locator, padding = false) {
  const position = await point(locator, padding);
  await page.mouse.click(position.x, position.y);
}
async function expectDetails(page: Page, taskTitle = title) {
  const dialog = page.getByRole("dialog", {
    name: "タスクの詳細",
    exact: true,
  });
  await expect(dialog).toHaveCount(1);
  await expect(dialog.getByLabel("タスク名", { exact: true })).toHaveValue(
    taskTitle,
  );
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
}
async function toggle(page: Page, surface: Locator) {
  await surface
    .getByRole("button", { name: `${title}を完了にする`, exact: true })
    .click();
  await expect(
    surface.getByRole("button", {
      name: `${title}を未着手に戻す`,
      exact: true,
    }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("dialog", { name: "タスクの詳細" })).toHaveCount(
    0,
  );
}
test.beforeAll(async () => {
  projectId = (
    await client().projects.create({
      workspaceId: "workspace-main",
      name: "詳細を開く範囲の検証",
      color: "#9580cf",
      emoji: "🎯",
      operationId: crypto.randomUUID(),
    })
  ).id;
});
test.beforeEach(async ({ page }) => {
  original = (await client().snapshot()).layout;
  created = [];
  await page.clock.install({ time: new Date("2026-10-12T03:00:00Z") });
});
test.afterEach(async ({ context }) => {
  await context.setOffline(false);
  for (const id of created) {
    const { task } = await client().tasks.get({ id });
    await client().tasks.delete({
      id,
      version: task.version,
      operationId: crypto.randomUUID(),
    });
  }
  await saveLayout(original);
});

test("list metadata and padding open details without updating the task; keyboard still works", async ({
  page,
}) => {
  const id = await create();
  const before = (await client().tasks.get({ id })).task;
  const source = await login(page, "list");
  const row = source.locator(".task-row").filter({ hasText: title });
  for (const selector of [".priority", ".avatar", ".due"]) {
    await click(page, row.locator(selector));
    await expectDetails(page);
  }
  await click(page, row, true);
  await expectDetails(page);
  const name = row
    .getByRole("button", { name: /名前以外から開くタスク/ })
    .last();
  for (const key of ["Enter", "Space"]) {
    await name.focus();
    await page.keyboard.press(key);
    await expectDetails(page);
  }
  expect((await client().tasks.get({ id })).task).toEqual(before);
  await toggle(page, row);
  await expect(
    source.getByRole("button", { name: "タスクを追加", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: "output/task-open-surface/2026-10-12/list.png",
  });
});

for (const type of ["board", "cards"] as const) {
  test(`${type} project, description, footer and padding open details; completion stays separate`, async ({
    page,
  }) => {
    const id = await create();
    const source = await login(page, type);
    const card = source
      .locator(type === "cards" ? ".gallery-card" : ".task-card")
      .filter({ hasText: title });
    for (const selector of [
      ".project-badge",
      ".card-description",
      ".due",
      ".avatar",
    ]) {
      await click(page, card.locator(selector));
      await expectDetails(page);
    }
    await click(page, card, true);
    await expectDetails(page);
    await toggle(page, source);
    expect((await client().tasks.get({ id })).task.status).toBe("done");
  });
}

test("timeline label and empty date track open the correct task, including unscheduled and sticky labels", async ({
  page,
}) => {
  await create({ startDate: "2026-10-14", startAt: null });
  const unscheduled = "日付なしのタスク";
  await create({ title: unscheduled, dueDate: null });
  const source = await login(page, "timeline");
  const row = source.locator("article.timeline-row").filter({ hasText: title });
  await click(page, row.locator(".timeline-task-label"), true);
  await expectDetails(page);
  // The first day is outside the actual task bar, so this exercises empty track.
  await click(page, row.locator(".timeline-track-day").first());
  await expectDetails(page);
  await row.locator(".timeline-bar").click();
  await expectDetails(page);
  const label = row.locator(".timeline-task-label");
  const before = await label.boundingBox();
  await source.locator(".timeline-scroll").hover();
  await page.mouse.wheel(600, 0);
  await expect
    .poll(() =>
      source.locator(".timeline-scroll").evaluate((node) => node.scrollLeft),
    )
    .toBeGreaterThan(0);
  await expect.poll(async () => (await label.boundingBox())?.x).toBe(before?.x);
  await click(page, label, true);
  await expectDetails(page);
  await source.locator(".timeline-unscheduled > summary").click();
  await click(page, source.locator(".timeline-unscheduled-task"), true);
  await expectDetails(page, unscheduled);
  await toggle(page, row);
});

test("summary and calendar day list padding open details; only completion keeps the list open", async ({
  page,
}) => {
  await create();
  await login(page, "list", true);
  await page
    .getByRole("button", { name: "すべてのタスクの詳細を見る", exact: true })
    .click();
  const summary = page.getByRole("dialog", {
    name: "すべてのタスク",
    exact: true,
  });
  await click(page, summary.locator(".summary-detail-task"), true);
  await expectDetails(page);
  await page
    .getByRole("button", { name: "すべてのタスクの詳細を見る", exact: true })
    .click();
  await expect(summary).toBeVisible();
  await toggle(page, summary);
  await summary.getByRole("button", { name: "閉じる", exact: true }).click();
  await page
    .getByRole("region", { name: "カレンダー", exact: true })
    .getByRole("button", { name: `${date}のタスクを見る`, exact: true })
    .click();
  const day = page.getByRole("dialog");
  await click(page, day.locator(".summary-detail-task"), true);
  await expectDetails(page);
  await page
    .getByRole("region", { name: "カレンダー", exact: true })
    .getByRole("button", { name: `${date}のタスクを見る`, exact: true })
    .click();
  await expect(day).toBeVisible();
  await day
    .getByRole("button", { name: `${title}を未着手に戻す`, exact: true })
    .click();
  await expect(day).toBeVisible();
  await expect(page.getByRole("dialog", { name: "タスクの詳細" })).toHaveCount(
    0,
  );
});

test("gallery attachment links still open the file without opening task details", async ({
  page,
}) => {
  await create();
  const source = await login(page, "cards");
  const card = source.locator(".gallery-card").filter({ hasText: title });
  await click(page, card.locator(".card-description"));
  const dialog = page.getByRole("dialog", {
    name: "タスクの詳細",
    exact: true,
  });
  await dialog.locator('input[type="file"]').setInputFiles({
    name: "説明資料.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.7\nLocal test file"),
  });
  await expect(dialog.locator(".file-chip")).toContainText("説明資料.pdf");
  await dialog.getByRole("button", { name: "変更を保存", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const link = card.getByRole("link", { name: /説明資料.pdf/ });
  const href = await link.getAttribute("href");
  if (!href) throw new Error("Attachment link missing");
  await page.context().route(`**${href}`, (route) =>
    route.fulfill({
      contentType: "text/plain",
      body: "Local test attachment",
    }),
  );
  const popup = page.waitForEvent("popup");
  await link.click();
  const file = await popup;
  await expect(file).toHaveURL(new RegExp(href));
  await expect(dialog).toHaveCount(0);
  await file.close();
});

test("dragging list metadata onto a calendar changes the deadline without opening details", async ({
  page,
}) => {
  const id = await create();
  await page.setViewportSize({ width: 1920, height: 1200 });
  const source = await login(page, "list", true);
  const origin = await point(source.locator(".task-row .priority"));
  await page.mouse.move(origin.x, origin.y);
  await page.mouse.down();
  await page.mouse.move(origin.x + 12, origin.y, { steps: 3 });
  await expect(page.locator(".task-drag-preview")).toBeVisible();
  const target = page.locator('.fc-daygrid-day[data-date="2026-10-22"]');
  const destination = await point(target);
  await page.mouse.move(destination.x, destination.y, { steps: 15 });
  await expect(target).toHaveAttribute("data-task-drop", "allowed");
  await page.mouse.up();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect
    .poll(async () => (await client().tasks.get({ id })).task.dueDate)
    .toBe("2026-10-22");
  // dnd-kit keeps its document click guard for 50ms after pointer release.
  // Let the installed clock finish that cleanup before a separate click.
  await page.clock.runFor(60);
  await click(page, source.locator(".task-row .due"));
  await expectDetails(page);
});

test("offline task details remain accessible and disabled completion is not intercepted", async ({
  page,
  context,
}) => {
  const id = await create();
  const source = await login(page, "list");
  const row = source.locator(".task-row").filter({ hasText: title });
  await expect(row).toBeVisible();
  await context.setOffline(true);
  await expect(page.locator(".offline-banner")).toBeVisible();
  await click(page, row.locator(".due"));
  await expectDetails(page);
  const checkbox = row.getByRole("button", {
    name: `${title}を完了にする`,
    exact: true,
  });
  await expect(checkbox).toBeDisabled();
  await click(page, checkbox);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await context.setOffline(false);
  expect((await client().tasks.get({ id })).task.status).toBe("todo");
});

test.describe("touch", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
  test("a mobile metadata tap opens details and tapping completion does not", async ({
    page,
  }) => {
    await create();
    await login(page, "list");
    const row = page.locator(".task-row").filter({ hasText: title }).first();
    const due = await point(row.locator(".due"));
    await page.touchscreen.tap(due.x, due.y);
    await expectDetails(page);
    const box = await point(
      row.getByRole("button", { name: `${title}を完了にする`, exact: true }),
    );
    await page.touchscreen.tap(box.x, box.y);
    await expect(
      row.getByRole("button", { name: `${title}を未着手に戻す`, exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.locator(".task-drag-preview")).toHaveCount(0);
    await page.screenshot({
      path: "output/task-open-surface/2026-10-12/mobile.png",
    });
  });
});
