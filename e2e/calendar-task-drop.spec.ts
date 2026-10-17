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

const screenshots = "output/calendar-task-drop/2026-10-11";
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
let original: Layout;
async function saveLayout(layout: Layout) {
  const snapshot = await client().snapshot();
  await client().layout.save({
    workspaceId: "workspace-main",
    version: snapshot.layoutVersion,
    layout,
    operationId: crypto.randomUUID(),
  });
}
async function setup(
  page: Page,
  type: ViewConfig["type"],
  fields: Partial<TaskFields> = {},
  calendars?: ViewConfig[],
) {
  const api = client();
  const project = await api.projects.create({
    workspaceId: "workspace-main",
    name: "ドラッグで期限を変更",
    color: "#6686b0",
    emoji: "📅",
    operationId: crypto.randomUUID(),
  });
  const title = "デザイン案を確認する";
  const task = await api.tasks.create({
    title,
    description: "カレンダーにドラッグして期限を設定",
    projectId: project.id,
    priority: "medium",
    assigneeId: "demo-owner",
    ...fields,
    operationId: crypto.randomUUID(),
  });
  await saveLayout({
    ...DEFAULT_LAYOUT,
    theme: "dark",
    views: [
      {
        ...DEFAULT_LAYOUT.views[0],
        id: "source",
        title: "タスク",
        type,
        width: 1,
      },
      ...(calendars ?? [{ ...DEFAULT_LAYOUT.views[1], width: 2 }]),
    ],
  });
  await page.goto(`/?project=${project.id}`);
  const source = page.locator('[data-view-id="source"]');
  const origin = source
    .locator(
      type === "list"
        ? ".task-name"
        : type === "timeline"
          ? ".timeline-task-title"
          : ".card-title > button:last-child",
    )
    .filter({ hasText: title });
  await expect(origin).toBeVisible();
  return { api, project, task, title, source, origin };
}
async function begin(page: Page, origin: Locator) {
  await origin.scrollIntoViewIfNeeded();
  const box = await origin.boundingBox();
  if (!box) throw new Error("Task drag coordinates missing");
  const x = box.x + Math.min(50, box.width / 2),
    y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 12, y, { steps: 3 });
  await expect(page.locator(".task-drag-preview")).toBeVisible();
  await expect(page.locator(".view-drag-preview")).toHaveCount(0);
}
async function overDay(
  page: Page,
  day: string,
  calendar = page.locator(".view-calendar").first(),
  validity = "allowed",
) {
  const cell = calendar.locator(`.fc-daygrid-day[data-date="${day}"]`);
  const box = await cell.boundingBox();
  if (!box) throw new Error("Calendar day coordinates missing");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {
    steps: 15,
  });
  await expect(cell).toHaveAttribute("data-task-drop", validity);
  await expect(page.locator(".task-drag-preview")).toBeVisible();
  return cell;
}
async function drag(page: Page, origin: Locator, day: string) {
  await begin(page, origin);
  await overDay(page, day);
  await page.mouse.up();
  await expect(page.locator(".task-drag-preview")).toHaveCount(0);
  await expect(page.locator("[data-task-drop]")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
}
test.beforeEach(async ({ page }) => {
  original = (await client().snapshot()).layout;
  await page.setViewportSize({ width: 1920, height: 1200 });
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: "demo-owner",
      url: test.info().project.use.baseURL ?? "http://127.0.0.1:8820",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.clock.install({ time: new Date("2026-10-11T03:00:00Z") });
});
test.afterEach(async () => {
  await saveLayout(original);
});

test("list tasks gain a deadline on drop and all views retain it after reload", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  const { api, task, origin, title, source } = await setup(page, "list");
  await begin(page, origin);
  await overDay(page, "2026-10-14");
  await page.screenshot({ path: `${screenshots}/desktop-drag.png` });
  await page.mouse.up();
  await expect
    .poll(async () => (await api.tasks.get({ id: task.id })).task.dueDate)
    .toBe("2026-10-14");
  await expect(source.locator(".due")).toContainText("10/14");
  await expect(
    page.locator(
      `.fc-daygrid-day[data-date="2026-10-14"] .fc-event[data-task-id="${task.id}"]`,
    ),
  ).toHaveCount(1);
  await page.reload();
  await expect(source.locator(".task-row")).toContainText("10/14");
  await source
    .getByRole("button", { name: `${title}を完了にする`, exact: true })
    .click();
  await expect(source.locator(".task-row")).toHaveClass(/task-done/);
  await origin.click();
  await expect(page.getByLabel("タスク名", { exact: true })).toHaveValue(title);
  await page.keyboard.press("Escape");
  expect(errors).toEqual([]);
  await page.screenshot({ path: `${screenshots}/desktop-saved.png` });
});

test("card drops preserve Tokyo time, range start, fields and saved card order", async ({
  page,
}) => {
  const startAt = "2026-10-12T01:00:30.500Z",
    dueAt = "2026-10-14T02:30:45.123Z";
  const { api, task, origin } = await setup(page, "cards", {
    startAt,
    startDate: null,
    dueAt,
    dueDate: null,
    status: "in_progress",
  });
  const before = (await api.snapshot()).layout;
  await drag(page, origin, "2026-10-16");
  await expect
    .poll(async () => (await api.tasks.get({ id: task.id })).task.dueAt)
    .toBe("2026-10-16T02:30:45.123Z");
  expect((await api.tasks.get({ id: task.id })).task).toMatchObject({
    startAt,
    startDate: null,
    dueDate: null,
    status: "in_progress",
    priority: "medium",
    assigneeId: "demo-owner",
  });
  expect((await api.snapshot()).layout).toEqual(before);
  await expect(
    page.locator(`.fc-event[data-task-id="${task.id}"]`),
  ).toHaveAttribute("title", /2026-10-12〜2026-10-16/);
});

test("board drops change a deadline without moving status, including over another period bar", async ({
  page,
}) => {
  const { api, task, origin, source, project } = await setup(page, "board", {
    dueDate: "2026-10-12",
  });
  await api.tasks.create({
    title: "期間のタスク",
    projectId: project.id,
    startDate: "2026-10-13",
    startAt: null,
    dueDate: "2026-10-17",
    operationId: crypto.randomUUID(),
  });
  await page.reload();
  await begin(page, origin);
  const day = page.locator('.fc-daygrid-day[data-date="2026-10-15"]');
  const box = await day.boundingBox();
  const bar = page.locator(".fc-event").filter({ hasText: "期間のタスク" });
  const barBox = await bar.boundingBox();
  if (!box || !barBox) throw new Error("Period bar coordinates missing");
  await page.mouse.move(box.x + box.width / 2, barBox.y + barBox.height / 2, {
    steps: 15,
  });
  await expect(day).toHaveAttribute("data-task-drop", "allowed");
  await page.mouse.up();
  await expect
    .poll(async () => (await api.tasks.get({ id: task.id })).task.dueDate)
    .toBe("2026-10-15");
  expect((await api.tasks.get({ id: task.id })).task.status).toBe("todo");
  await expect(
    source
      .locator(".board-todo .task-card")
      .filter({ hasText: "デザイン案を確認する" }),
  ).toHaveCount(1);
});

test("timeline drops resize only the deadline of a period", async ({
  page,
}) => {
  const { api, task, origin } = await setup(page, "timeline", {
    startDate: "2026-10-12",
    startAt: null,
    dueDate: "2026-10-18",
  });
  await drag(page, origin, "2026-10-15");
  await expect
    .poll(async () => (await api.tasks.get({ id: task.id })).task.dueDate)
    .toBe("2026-10-15");
  expect((await api.tasks.get({ id: task.id })).task.startDate).toBe(
    "2026-10-12",
  );
  await expect(page.locator(".timeline-bar")).toHaveAttribute(
    "aria-label",
    /2026-10-12から2026-10-15/,
  );
});

test("multiple calendars and a month change use the actual hovered date without changing filters", async ({
  page,
}) => {
  const calendars = [
    {
      ...DEFAULT_LAYOUT.views[1],
      id: "calendar-filtered",
      statuses: ["done" as const],
      width: 1 as const,
    },
    { ...DEFAULT_LAYOUT.views[1], id: "calendar-next", width: 1 as const },
  ];
  const { api, task, origin } = await setup(page, "list", {}, calendars);
  const calendar = page.locator('[data-view-id="calendar-next"]');
  await calendar.locator(".fc-next-button").click();
  await begin(page, origin);
  await overDay(page, "2026-11-14", calendar);
  await page.mouse.up();
  await expect
    .poll(async () => (await api.tasks.get({ id: task.id })).task.dueDate)
    .toBe("2026-11-14");
  await expect(calendar.locator(".fc-event")).toHaveCount(1);
  await expect(
    page.locator('[data-view-id="calendar-filtered"] .fc-event'),
  ).toHaveCount(0);
  expect((await api.snapshot()).layout.views[1].statuses).toEqual(["done"]);
});

test("an invalid start boundary, Escape, outside drop, same date and offline do not save", async ({
  page,
  context,
}) => {
  const { api, task, origin } = await setup(page, "list", {
    startDate: "2026-10-15",
    startAt: null,
    dueDate: "2026-10-18",
  });
  let writes = 0;
  await page.route("**/api/rpc/tasks/update", (route) => {
    writes++;
    return route.continue();
  });
  await begin(page, origin);
  await overDay(page, "2026-10-14", undefined, "invalid");
  await page.mouse.up();
  await expect(
    page.locator("[data-sonner-toast]").filter({ hasText: "期限は開始以降" }),
  ).toBeVisible();
  await begin(page, origin);
  await overDay(page, "2026-10-16");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(page.locator("[data-task-drop]")).toHaveCount(0);
  await begin(page, origin);
  await overDay(page, "2026-10-16");
  await page.mouse.move(6, 6, { steps: 15 });
  await expect(page.locator("[data-task-drop]")).toHaveCount(0);
  await page.mouse.up();
  await drag(page, origin, "2026-10-18");
  await begin(page, origin);
  await overDay(page, "2026-10-16");
  await context.setOffline(true);
  await expect(page.locator(".offline-banner")).toBeVisible();
  await page.mouse.up();
  await context.setOffline(false);
  await expect(page.locator(".offline-banner")).toHaveCount(0);
  expect(writes).toBe(0);
  expect((await api.tasks.get({ id: task.id })).task.dueDate).toBe(
    "2026-10-18",
  );
});

test("failed and conflicting saves preserve data and can retry with the latest version", async ({
  page,
}) => {
  const { api, task, origin } = await setup(page, "list", {
    dueDate: "2026-10-12",
  });
  let requests = 0;
  await page.route("**/api/rpc/tasks/update", async (route) => {
    requests++;
    if (requests === 1)
      return route.fulfill({
        status: 503,
        contentType: "application/json",
        body: '{"message":"Local test failure"}',
      });
    if (requests === 2) {
      const latest = (await api.tasks.get({ id: task.id })).task;
      await api.tasks.update({
        ...latest,
        description: "別の端末で更新した内容",
        attachmentIds: [],
        operationId: crypto.randomUUID(),
      });
    }
    await route.continue();
  });
  await drag(page, origin, "2026-10-14");
  await expect(
    page
      .locator("[data-sonner-toast]")
      .filter({ hasText: /Service Unavailable|Local test failure/ }),
  ).toBeVisible();
  expect((await api.tasks.get({ id: task.id })).task.dueDate).toBe(
    "2026-10-12",
  );
  await drag(page, origin, "2026-10-14");
  await expect(
    page.locator("[data-sonner-toast]").filter({ hasText: /別の端末|競合/ }),
  ).toBeVisible();
  expect((await api.tasks.get({ id: task.id })).task).toMatchObject({
    dueDate: "2026-10-12",
    description: "別の端末で更新した内容",
  });
  await drag(page, origin, "2026-10-14");
  await expect
    .poll(async () => (await api.tasks.get({ id: task.id })).task.dueDate)
    .toBe("2026-10-14");
  expect((await api.tasks.get({ id: task.id })).task.description).toBe(
    "別の端末で更新した内容",
  );
  expect(requests).toBe(3);
});

test("a second drop during a pending save does not send a duplicate update", async ({
  page,
}) => {
  const { api, task, origin } = await setup(page, "cards");
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let requests = 0;
  await page.route("**/api/rpc/tasks/update", async (route) => {
    requests++;
    await held;
    await route.continue();
  });
  try {
    await drag(page, origin, "2026-10-14");
    await expect.poll(() => requests).toBe(1);
    await drag(page, origin, "2026-10-15");
    expect(requests).toBe(1);
  } finally {
    release();
  }
  await expect
    .poll(async () => (await api.tasks.get({ id: task.id })).task.dueDate)
    .toBe("2026-10-14");
});

test("same-day drops do not rewrite an equivalent deadline timestamp format", async ({
  page,
}) => {
  const dueAt = "2026-10-14T11:30:45+09:00";
  const { api, task, origin } = await setup(page, "cards", {
    dueAt,
    dueDate: null,
  });
  let writes = 0;
  await page.route("**/api/rpc/tasks/update", (route) => {
    writes++;
    return route.continue();
  });
  await drag(page, origin, "2026-10-14");
  expect(writes).toBe(0);
  expect((await api.tasks.get({ id: task.id })).task).toMatchObject({
    dueAt,
    version: 1,
  });
});

test("weekly calendar date columns also accept tasks while keeping their deadline time", async ({
  page,
}) => {
  const { api, task, origin } = await setup(page, "list", {
    dueAt: "2026-10-14T02:30:00.000Z",
    dueDate: null,
  });
  const calendar = page.locator(".view-calendar");
  await calendar.locator(".fc-timeGridWeek-button").click();
  await calendar.locator(".fc-next-button").click();
  await begin(page, origin);
  const column = calendar.locator('.fc-timegrid-col[data-date="2026-10-15"]');
  const box = await column.boundingBox();
  if (!box) throw new Error("Weekly date column missing");
  await page.mouse.move(box.x + box.width / 2, box.y + 45, { steps: 15 });
  await expect(column).toHaveAttribute("data-task-drop", "allowed");
  await page.mouse.up();
  await expect
    .poll(async () => (await api.tasks.get({ id: task.id })).task.dueAt)
    .toBe("2026-10-15T02:30:00.000Z");
});

test("scrolling between vertically arranged views retains the task and correct date target", async ({
  page,
}) => {
  const { api, task, origin } = await setup(page, "list");
  const snapshot = await api.snapshot();
  await saveLayout({
    ...snapshot.layout,
    views: snapshot.layout.views.map((view) => ({ ...view, width: 3 })),
  });
  await page.setViewportSize({ width: 1440, height: 850 });
  await page.reload();
  await begin(page, origin);
  await page.mouse.move(1350, 810, { steps: 10 });
  await expect
    .poll(() => page.evaluate(() => window.scrollY))
    .toBeGreaterThan(80);
  const day = page.locator('.fc-daygrid-day[data-date="2026-10-14"]');
  await day.scrollIntoViewIfNeeded();
  await overDay(page, "2026-10-14");
  await page.mouse.up();
  await expect
    .poll(async () => (await api.tasks.get({ id: task.id })).task.dueDate)
    .toBe("2026-10-14");
  await expect(page.locator(".view-drag-preview")).toHaveCount(0);
});

test("phone long-press dragging saves a date and ordinary touch scrolling does not start a drag", async ({
  page,
}) => {
  const { api, task, origin } = await setup(page, "list");
  await page.setViewportSize({ width: 390, height: 1500 });
  const session = await page.context().newCDPSession(page);
  const box = await origin.boundingBox();
  if (!box) throw new Error("Phone task coordinates missing");
  const x = box.x + 45,
    y = box.y + 15;
  await session.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x, y }],
  });
  await session.send("Input.dispatchTouchEvent", {
    type: "touchMove",
    touchPoints: [{ x, y: y - 30 }],
  });
  await session.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await expect(page.locator(".task-drag-preview")).toHaveCount(0);
  await origin.scrollIntoViewIfNeeded();
  const start = await origin.boundingBox();
  const day = page.locator('.fc-daygrid-day[data-date="2026-10-14"]');
  if (!start) throw new Error("Phone drag start missing");
  const from = { x: start.x + 45, y: start.y + 15 };
  await session.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [from],
  });
  await expect(page.locator(".task-drag-preview")).toBeVisible();
  // The preceding touch scroll can settle while the long press activates.
  const end = await day.boundingBox();
  if (!end) throw new Error("Phone drag target missing");
  const to = { x: end.x + end.width / 2, y: end.y + end.height / 2 };
  for (let step = 1; step <= 12; step++)
    await session.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: [
        {
          x: from.x + ((to.x - from.x) * step) / 12,
          y: from.y + ((to.y - from.y) * step) / 12,
        },
      ],
    });
  await expect(day).toHaveAttribute("data-task-drop", "allowed");
  await session.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await expect
    .poll(async () => (await api.tasks.get({ id: task.id })).task.dueDate)
    .toBe("2026-10-14");
  await expect(page.locator(".task-row")).toContainText("10/14");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: `${screenshots}/mobile-saved.png`,
    fullPage: true,
  });
  await session.detach();
});
