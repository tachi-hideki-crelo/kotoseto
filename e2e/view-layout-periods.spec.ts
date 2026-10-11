import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import {
  DEFAULT_LAYOUT,
  type Layout,
  type TaskFields,
} from "../packages/shared/src/index";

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
let original: Layout, projectId: string;
const viewIds = ["view-list", "view-cards", "view-calendar"];
async function saveLayout(layout: Layout) {
  const snapshot = await client().snapshot();
  await client().layout.save({
    workspaceId: "workspace-main",
    version: snapshot.layoutVersion,
    layout,
    operationId: crypto.randomUUID(),
  });
}
async function create(title: string, fields: Partial<TaskFields> = {}) {
  return client().tasks.create({
    title,
    projectId,
    ...fields,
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
async function beginDrag(
  page: Page,
  origin: Locator,
  preview = ".view-drag-preview",
) {
  await origin.scrollIntoViewIfNeeded();
  if (preview === ".task-drag-preview")
    await origin.evaluate((node) =>
      node.scrollIntoView({ block: "center", inline: "nearest" }),
    );
  const box = await origin.boundingBox();
  if (!box) throw new Error("Drag origin is missing");
  const point = {
    x: box.x + Math.min(60, box.width / 2),
    y: box.y + box.height / 2,
  };
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(point.x + 12, point.y, { steps: 3 });
  await expect(page.locator(preview)).toBeVisible();
}
async function dragCalendarToGap(page: Page) {
  const list = page.locator('[data-view-id="view-list"]');
  const calendar = page.locator('[data-view-id="view-calendar"]');
  await list.scrollIntoViewIfNeeded();
  const source = await calendar.locator(".panel-header h2").boundingBox();
  const destination = await list.boundingBox();
  const grid = await page.locator(".views-grid").boundingBox();
  if (!source || !destination || !grid)
    throw new Error("View coordinates are missing");
  await beginDrag(page, calendar.locator(".panel-header h2"));
  // This blank area above the calendar is exactly the layout reported by the user.
  await page.mouse.move(grid.x + grid.width - 30, destination.y + 35, {
    steps: 15,
  });
  await expect(list).toHaveClass(/view-drop-after/);
  await page.mouse.up();
  await expect
    .poll(() => order(page))
    .toEqual(["view-list", "view-calendar", "view-cards"]);
  await expect(page.getByRole("dialog")).toHaveCount(0);
}
async function resize(
  page: Page,
  panel: Locator,
  side: "left" | "right",
  delta: number,
) {
  const handle = panel.locator(`.resize-${side}`);
  await handle.scrollIntoViewIfNeeded();
  const box = await handle.boundingBox();
  if (!box) throw new Error("Resize handle is missing");
  const x = box.x + box.width / 2,
    y = box.y + 70;
  await page.mouse.move(x, y);
  await expect(handle).toHaveCSS("cursor", "ew-resize");
  await page.mouse.down();
  await page.mouse.move(x + delta, y, { steps: 12 });
  await page.mouse.up();
}
test.beforeEach(async ({ page }) => {
  original = (await client().snapshot()).layout;
  projectId = (
    await client().projects.create({
      workspaceId: "workspace-main",
      name: `ビュー操作 ${crypto.randomUUID().slice(0, 6)}`,
      color: "#6686b0",
      emoji: "📅",
      operationId: crypto.randomUUID(),
    })
  ).id;
  const list = DEFAULT_LAYOUT.views[0];
  await saveLayout({
    ...DEFAULT_LAYOUT,
    theme: "dark",
    views: [
      list,
      { ...list, id: "view-cards", title: "カード", type: "cards", width: 2 },
      DEFAULT_LAYOUT.views[1],
    ],
  });
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: "demo-owner",
      url: test.info().project.use.baseURL ?? "http://127.0.0.1:8830",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.clock.install({ time: new Date("2026-10-11T03:00:00Z") });
});
test.afterEach(async () => {
  await saveLayout(original);
});

test("title-row dragging fills the upper gap immediately and rapid edge resizing saves in order", async ({
  page,
}) => {
  await create("期間のあるタスク", {
    startDate: "2026-10-12",
    startAt: null,
    dueDate: "2026-10-16",
    dueAt: null,
  });
  await page.goto(`/?project=${projectId}`);
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let requests = 0;
  await page.route("**/api/rpc/layout/save", async (route) => {
    requests++;
    if (requests === 1) await held;
    await route.continue();
  });
  await dragCalendarToGap(page);
  await expect(page.locator(".views-grid")).toHaveAttribute(
    "aria-busy",
    "true",
  );
  const calendar = page.locator('[data-view-id="view-calendar"]');
  const listBox = await page
    .locator('[data-view-id="view-list"]')
    .boundingBox();
  const calendarBox = await calendar.boundingBox();
  expect(calendarBox?.y).toBeCloseTo(listBox?.y ?? 0, 0);
  await resize(page, calendar, "left", -500);
  await expect(calendar).toHaveAttribute("data-width", "2");
  expect(requests).toBe(1);
  release();
  await expect(page.locator(".views-grid")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  expect(requests).toBe(2);
  const saved = await client().snapshot();
  expect(saved.layout.views.map((view) => view.id)).toEqual([
    "view-list",
    "view-calendar",
    "view-cards",
  ]);
  expect(saved.layout.views[1].width).toBe(2);
  await page.reload();
  await expect(calendar).toHaveAttribute("data-width", "2");
  await resize(page, calendar, "right", -500);
  await expect(calendar).toHaveAttribute("data-width", "1");
  await expect(page.locator(".views-grid")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  await page.screenshot({
    path: "output/view-layout-periods/desktop-layout.png",
    fullPage: true,
  });
});

test("view keyboard moves/cancel, failed saves, offline handles and resize cancellation remain safe", async ({
  page,
  context,
}) => {
  await page.goto(`/?project=${projectId}`);
  const list = page.locator('[data-view-id="view-list"]');
  const handle = list.getByRole("button", {
    name: "タスク一覧の配置を変更",
    exact: true,
  });
  await handle.focus();
  await page.keyboard.press("Space", { delay: 30 });
  await expect(page.locator(".view-drag-preview")).toBeVisible();
  await page.keyboard.press("ArrowDown", { delay: 30 });
  await page.keyboard.press("Escape");
  await expect.poll(() => order(page)).toEqual(viewIds);
  const edge = list.locator(".resize-right");
  await edge.focus();
  await page.keyboard.press("ArrowRight");
  await expect(list).toHaveAttribute("data-width", "3");
  await expect(page.locator(".views-grid")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  await edge.press("ArrowLeft");
  await expect(list).toHaveAttribute("data-width", "2");
  await expect(page.locator(".views-grid")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  const beforeCancel = (await client().snapshot()).layoutVersion;
  const edgeBox = await edge.boundingBox();
  if (!edgeBox) throw new Error("Resize cancellation coordinates missing");
  await page.mouse.move(edgeBox.x + 4, edgeBox.y + 70);
  await page.mouse.down();
  await page.mouse.move(edgeBox.x + 504, edgeBox.y + 70, { steps: 12 });
  await expect(list).toHaveAttribute("data-width", "3");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(list).toHaveAttribute("data-width", "2");
  expect((await client().snapshot()).layoutVersion).toBe(beforeCancel);
  // Cancelling the wider grid can move the viewport through scroll anchoring.
  // Locate the same handle again rather than resizing a neighbouring panel.
  await edge.scrollIntoViewIfNeeded();
  const returnBox = await edge.boundingBox();
  if (!returnBox) throw new Error("Resize return coordinates missing");
  await page.mouse.move(returnBox.x + 4, returnBox.y + 70);
  await page.mouse.down();
  await page.mouse.move(returnBox.x + 504, returnBox.y + 70, { steps: 12 });
  await expect(list).toHaveAttribute("data-width", "3");
  await page.mouse.move(returnBox.x + 4, returnBox.y + 70, { steps: 12 });
  await expect(list).toHaveAttribute("data-width", "2");
  await page.mouse.up();
  expect((await client().snapshot()).layoutVersion).toBe(beforeCancel);
  await handle.focus();
  await page.keyboard.press("Space", { delay: 30 });
  await page.keyboard.press("ArrowDown", { delay: 30 });
  await page.keyboard.press("Space");
  await expect
    .poll(() => order(page))
    .toEqual(["view-cards", "view-list", "view-calendar"]);
  await expect(page.locator(".views-grid")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  await page.reload();
  await expect
    .poll(() => order(page))
    .toEqual(["view-cards", "view-list", "view-calendar"]);
  await page.route("**/api/rpc/layout/save", (route) => route.abort());
  await edge.press("ArrowRight");
  await expect(page.locator("[data-sonner-toast]")).toContainText(
    /通信|接続|失敗|fetch/i,
  );
  await expect(list).toHaveAttribute("data-width", "2");
  await page.unroute("**/api/rpc/layout/save");
  await context.setOffline(true);
  await expect(handle).toBeDisabled();
  await expect(edge).toBeDisabled();
  await context.setOffline(false);
});

test("whole cards reorder independently of panels and preserve completion, details and saved sorting", async ({
  page,
}) => {
  const a = await create("カードA", {
    dueDate: "2026-10-12",
    priority: "high",
  });
  const b = await create("カードB", {
    dueDate: "2026-10-13",
    priority: "low",
  });
  await page.goto(`/?project=${projectId}`);
  const cards = page.locator('[data-view-id="view-cards"]');
  const first = cards.locator(".gallery-card").filter({ hasText: "カードA" });
  const second = cards.locator(".gallery-card").filter({ hasText: "カードB" });
  await page.getByRole("button", { name: "並び替え", exact: true }).click();
  const prioritySort = page.getByRole("button", {
    name: "優先度順",
    exact: true,
  });
  await expect(prioritySort).toHaveAttribute("aria-pressed", "true");
  await expect(cards.locator(".gallery-card").first()).toContainText("カードA");
  await cards.scrollIntoViewIfNeeded();
  await beginDrag(
    page,
    second.getByRole("button", { name: "カードB", exact: true }),
    ".task-drag-preview",
  );
  const box = await first.boundingBox();
  if (!box) throw new Error("Destination card is missing");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {
    steps: 15,
  });
  await expect(page.locator(".view-drag-preview")).toHaveCount(0);
  await page.mouse.up();
  await expect(cards.locator(".gallery-card").first()).toContainText("カードB");
  await expect(
    page.getByRole("button", { name: "並び替え", exact: true }),
  ).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => order(page)).toEqual(viewIds);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".views-grid")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  await page.reload();
  await expect(cards.locator(".gallery-card").first()).toContainText("カードB");
  expect((await client().snapshot()).layout.views[1].taskOrder).toEqual([
    b.id,
    a.id,
  ]);
  await second
    .getByRole("button", { name: "カードBを完了にする", exact: true })
    .click();
  await expect(
    second.getByRole("button", { name: "カードBを未着手に戻す", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await second.getByRole("button", { name: "カードB", exact: true }).click();
  await expect(page.getByLabel("タスク名", { exact: true })).toHaveValue(
    "カードB",
  );
  await page.keyboard.press("Escape");
  await cards
    .getByRole("button", { name: "カードの表示設定", exact: true })
    .click();
  await page.getByLabel("並び順", { exact: true }).selectOption("due");
  await page.getByRole("button", { name: "設定を保存", exact: true }).click();
  await expect(cards.locator(".gallery-card").first()).toContainText("カードA");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".views-grid")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  const keyboardHandle = first.getByRole("button", {
    name: "カードAを並び替え",
    exact: true,
  });
  await keyboardHandle.focus();
  await page.keyboard.press("Space", { delay: 30 });
  await expect(page.locator(".task-drag-preview")).toBeVisible();
  await page.keyboard.press("ArrowRight", { delay: 30 });
  await page.keyboard.press("Escape");
  await expect(cards.locator(".gallery-card").first()).toContainText("カードA");
  await keyboardHandle.focus();
  await page.keyboard.press("Space", { delay: 30 });
  await page.keyboard.press("ArrowRight", { delay: 30 });
  await page.keyboard.press("Space");
  await expect(cards.locator(".gallery-card").first()).toContainText("カードB");
  await expect(page.locator(".views-grid")).toHaveAttribute(
    "aria-busy",
    "false",
  );
  await beginDrag(
    page,
    first.getByRole("button", { name: "カードA", exact: true }),
    ".task-drag-preview",
  );
  const cardsBox = await cards.boundingBox();
  if (!cardsBox) throw new Error("Card view bounds missing");
  await page.mouse.move(cardsBox.x - 30, cardsBox.y + 20, { steps: 10 });
  await page.mouse.up();
  await expect(cards.locator(".gallery-card").first()).toContainText("カードB");
  await page.route("**/api/rpc/layout/save", (route) => route.abort());
  await beginDrag(
    page,
    first.getByRole("button", { name: "カードA", exact: true }),
    ".task-drag-preview",
  );
  const secondBox = await second.boundingBox();
  if (!secondBox) throw new Error("Second card bounds missing");
  await page.mouse.move(
    secondBox.x + secondBox.width / 2,
    secondBox.y + secondBox.height / 2,
    { steps: 12 },
  );
  await page.mouse.up();
  await expect(page.locator("[data-sonner-toast]")).toContainText(
    /通信|接続|失敗|fetch/i,
  );
  await expect(cards.locator(".gallery-card").first()).toContainText("カードB");
});

test("calendar spans start to end, retains project colors and opens tasks on interior days", async ({
  page,
}) => {
  const date = await create("開始から終了まで", {
    startDate: "2026-10-12",
    startAt: null,
    dueDate: "2026-10-16",
    dueAt: null,
  });
  const timed = await create("時間指定の期間", {
    startDate: null,
    startAt: "2026-10-12T15:00:30.500Z",
    dueDate: null,
    dueAt: "2026-10-15T14:59:59.999Z",
  });
  await create("月またぎの期間", {
    startDate: "2026-10-29",
    startAt: null,
    dueDate: "2026-11-03",
    dueAt: null,
  });
  await page.goto(`/?project=${projectId}`);
  const calendar = page.locator('[data-view-id="view-calendar"]');
  const bar = calendar.locator(`.fc-event[data-task-id="${date.id}"]`);
  await expect(bar).toHaveCount(1);
  await calendar.scrollIntoViewIfNeeded();
  const cell = await calendar.locator('[data-date="2026-10-12"]').boundingBox();
  expect((await bar.boundingBox())?.width).toBeGreaterThan(
    (cell?.width ?? 0) * 4.5,
  );
  await expect(bar).toHaveCSS("background-color", "rgb(102, 134, 176)");
  expect(
    (
      await calendar
        .locator(`.fc-event[data-task-id="${timed.id}"]`)
        .boundingBox()
    )?.width,
  ).toBeGreaterThan((cell?.width ?? 0) * 2.5);
  await expect(
    calendar.locator(".fc-event").filter({ hasText: "月またぎの期間" }),
  ).toHaveCount(1);
  await calendar.locator(".fc-next-button").click();
  await expect(
    calendar.getByRole("heading", { name: "2026年11月", exact: true }),
  ).toBeVisible();
  await expect(
    calendar.locator(".fc-event").filter({ hasText: "月またぎの期間" }),
  ).toHaveCount(2);
  await calendar.locator(".fc-prev-button").click();
  await calendar
    .getByRole("button", { name: "2026-10-14のタスクを見る", exact: true })
    .click();
  await expect(
    page.getByRole("button", {
      name: "開始から終了までの詳細を開く",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: "時間指定の期間の詳細を開く",
      exact: true,
    }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "この日にタスクを追加", exact: true })
    .click();
  await expect(page.getByLabel("期限の日付", { exact: true })).toHaveValue(
    "2026-10-14",
  );
  await page.keyboard.press("Escape");
  await calendar.scrollIntoViewIfNeeded();
  const origin = await bar.boundingBox(),
    destination = await calendar
      .locator('[data-date="2026-10-14"]')
      .boundingBox();
  if (!origin || !destination)
    throw new Error("Calendar period drag coordinates missing");
  await page.mouse.move(origin.x + 10, origin.y + origin.height / 2);
  await page.mouse.down();
  await page.mouse.move(origin.x + 35, origin.y + 30, { steps: 8 });
  await expect(calendar.locator(".fc-event-dragging")).toBeVisible();
  await page.mouse.move(
    destination.x + destination.width / 2,
    destination.y + 35,
    { steps: 15 },
  );
  await page.mouse.up();
  await expect
    .poll(
      async () => (await client().tasks.get({ id: date.id })).task.startDate,
    )
    .toBe("2026-10-14");
  expect((await client().tasks.get({ id: date.id })).task.dueDate).toBe(
    "2026-10-18",
  );
  expect((await client().tasks.get({ id: timed.id })).task.startAt).toBe(
    "2026-10-12T15:00:30.500Z",
  );
  await page.screenshot({
    path: "output/view-layout-periods/calendar-periods.png",
    fullPage: true,
  });
});

test("weekly timed bars move both exact timestamps and failed moves restore the calendar", async ({
  page,
}) => {
  await saveLayout({
    ...DEFAULT_LAYOUT,
    views: [{ ...DEFAULT_LAYOUT.views[1], width: 3 }],
  });
  const startAt = "2026-10-13T01:00:30.500Z",
    dueAt = "2026-10-13T03:00:30.999Z";
  const task = await create("週の時間指定", {
    startDate: null,
    startAt,
    dueDate: null,
    dueAt,
  });
  await page.goto(`/?project=${projectId}`);
  const calendar = page.locator('[data-view-id="view-calendar"]');
  await calendar.locator(".fc-timeGridWeek-button").click();
  await calendar.locator(".fc-next-button").click();
  const event = calendar.locator(
    `.fc-timegrid-event[data-task-id="${task.id}"]`,
  );
  await expect(event).toHaveCount(1);
  const moveTo = async (date: string) => {
    await event.scrollIntoViewIfNeeded();
    const from = await event.boundingBox(),
      to = await calendar
        .locator(`.fc-timegrid-col[data-date="${date}"]`)
        .boundingBox();
    if (!from || !to) throw new Error("Timed calendar coordinates missing");
    const x = from.x + 10,
      y = from.y + 10;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 12, y, { steps: 3 });
    await expect(calendar.locator(".fc-event-dragging")).toBeVisible();
    await page.mouse.move(to.x + to.width / 2, y, { steps: 12 });
    await expect(
      calendar.locator(
        `.fc-timegrid-col[data-date="${date}"] .fc-event-dragging`,
      ),
    ).toBeVisible();
    await page.mouse.up();
  };
  await moveTo("2026-10-14");
  await expect
    .poll(async () => (await client().tasks.get({ id: task.id })).task.startAt)
    .toBe("2026-10-14T01:00:30.500Z");
  expect((await client().tasks.get({ id: task.id })).task.dueAt).toBe(
    "2026-10-14T03:00:30.999Z",
  );
  await expect(
    calendar.locator(
      '.fc-timegrid-col[data-date="2026-10-14"] .fc-timegrid-event',
    ),
  ).toHaveCount(1);
  await page.route("**/api/rpc/tasks/update", (route) => route.abort());
  await moveTo("2026-10-15");
  await expect(page.locator("[data-sonner-toast]")).toContainText(
    /通信|接続|失敗|fetch/i,
  );
  await expect(
    calendar.locator(
      '.fc-timegrid-col[data-date="2026-10-14"] .fc-timegrid-event',
    ),
  ).toHaveCount(1);
  expect((await client().tasks.get({ id: task.id })).task.startAt).toBe(
    "2026-10-14T01:00:30.500Z",
  );
});

test("phone calendar bars and cards fit their panels without horizontal page overflow", async ({
  page,
}) => {
  await create("スマホの期間", {
    startDate: "2026-10-12",
    startAt: null,
    dueDate: "2026-10-16",
    dueAt: null,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/?project=${projectId}`);
  const calendar = page.locator('[data-view-id="view-calendar"]');
  await expect(
    calendar.locator(".fc-event").filter({ hasText: "スマホの期間" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await expect(calendar.locator(".resize-right")).toBeHidden();
  await calendar.scrollIntoViewIfNeeded();
  await page.screenshot({
    path: "output/view-layout-periods/phone-calendar.png",
  });
});
