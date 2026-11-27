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
const shots = process.env.E2E_SHOTS;
async function shot(page: Page, name: string) {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
}
let original: Layout;
test.beforeEach(async ({ page }) => {
  original = (await client().snapshot()).layout;
  const list = DEFAULT_LAYOUT.views[0];
  await saveLayout({
    ...DEFAULT_LAYOUT,
    views: [
      list,
      { ...list, id: "view-board", title: "ボード", type: "board", width: 1 },
      { ...DEFAULT_LAYOUT.views[1], width: 1 },
    ],
  });
  // Tall enough for every panel to stay on screen through a drag: views in a
  // row stretch to its height, and a pointer at the middle of a tall one
  // would sit where the page scrolls itself near an edge, moving the panels
  // out from under it.
  await page.setViewportSize({ width: 1600, height: 2000 });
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
test.afterEach(async () => {
  await saveLayout(original);
});

test("the calendar marks holidays apart from tasks", async ({ page }) => {
  await page.goto("/");
  const calendar = page.locator('[data-view-id="view-calendar"]');
  await calendar.scrollIntoViewIfNeeded();
  const holiday = calendar.locator(".calendar-holiday", {
    hasText: "勤労感謝の日",
  });
  await expect(holiday).toHaveCount(1);
  await expect(
    holiday.getByRole("button", { name: "2026-11-23のタスクを見る" }),
  ).toBeVisible();
  await expect(holiday.locator(".calendar-holiday-name")).toHaveText(
    "勤労感謝の日",
  );
  await expect(
    calendar.locator(".calendar-holiday", { hasText: "文化の日" }),
  ).toHaveCount(1);
  // A holiday is text on the day, never an event bar.
  await expect(
    calendar.locator(".fc-event", { hasText: "勤労感謝の日" }),
  ).toHaveCount(0);
  await shot(page, "web-holidays");
});

test("dragging a view moves the others out of the way before letting go", async ({
  page,
}) => {
  await page.goto("/");
  const list = page.locator('[data-view-id="view-list"]');
  const calendar = page.locator('[data-view-id="view-calendar"]');
  const origin = calendar.locator(".panel-header h2");
  await origin.scrollIntoViewIfNeeded();
  const from = await origin.boundingBox();
  const to = await list.boundingBox();
  if (!from || !to) throw new Error("View coordinates are missing");
  await page.mouse.move(from.x + 20, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 32, from.y + from.height / 2, { steps: 3 });
  await expect(page.locator(".view-drag-preview")).toBeVisible();
  // Over the left half of the list, which sits in a row with the others: the
  // panels swap places while the button is still held.
  await page.mouse.move(to.x + 30, to.y + to.height / 2, { steps: 15 });
  await expect
    .poll(() =>
      page
        .locator(".views-grid > .view-panel")
        .evaluateAll((nodes) => nodes.map((node) => node.dataset.viewId)),
    )
    .toEqual(["view-calendar", "view-list", "view-board"]);
  await expect(page.locator(".view-drag-preview")).toContainText(
    "離すと、この位置に決まります",
  );
  await expect(page.locator(".view-drag-preview")).not.toContainText(
    "ここに移動",
  );
  await expect(calendar).toHaveClass(/panel-dragging/);
  await shot(page, "web-drag-preview");
  await page.mouse.up();
  await expect
    .poll(() =>
      page
        .locator(".views-grid > .view-panel")
        .evaluateAll((nodes) => nodes.map((node) => node.dataset.viewId)),
    )
    .toEqual(["view-calendar", "view-list", "view-board"]);
});

test("dragging a view out of the panels puts it back and letting go there saves nothing", async ({
  page,
}) => {
  await page.goto("/");
  const ids = () =>
    page
      .locator(".views-grid > .view-panel")
      .evaluateAll((nodes) => nodes.map((node) => node.dataset.viewId));
  await expect.poll(ids).toEqual(["view-list", "view-board", "view-calendar"]);
  const before = (await client().snapshot()).layoutVersion;
  const list = page.locator('[data-view-id="view-list"]');
  const origin = page
    .locator('[data-view-id="view-calendar"]')
    .locator(".panel-header h2");
  await origin.scrollIntoViewIfNeeded();
  const from = await origin.boundingBox();
  const to = await list.boundingBox();
  const grid = await page.locator(".views-grid").boundingBox();
  if (!from || !to || !grid) throw new Error("View coordinates are missing");
  await page.mouse.move(from.x + 20, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 32, from.y + from.height / 2, { steps: 3 });
  await page.mouse.move(to.x + 30, to.y + to.height / 2, { steps: 15 });
  await expect.poll(ids).toEqual(["view-calendar", "view-list", "view-board"]);
  // Out to the left of the panels: the order goes back while still held.
  await page.mouse.move(grid.x - 60, to.y + to.height / 2, { steps: 10 });
  await expect.poll(ids).toEqual(["view-list", "view-board", "view-calendar"]);
  await expect(page.locator(".view-drag-preview")).toContainText(
    "置きたい位置まで動かして、離してください",
  );
  await page.mouse.up();
  await expect(page.locator(".view-drag-preview")).toHaveCount(0);
  await expect.poll(ids).toEqual(["view-list", "view-board", "view-calendar"]);
  expect((await client().snapshot()).layoutVersion).toBe(before);
});

test("a touch elsewhere does not move a mouse drag, and letting go keeps the mouse's place", async ({
  page,
}) => {
  await page.goto("/");
  const ids = () =>
    page
      .locator(".views-grid > .view-panel")
      .evaluateAll((nodes) => nodes.map((node) => node.dataset.viewId));
  await expect.poll(ids).toEqual(["view-list", "view-board", "view-calendar"]);
  const list = page.locator('[data-view-id="view-list"]');
  const origin = page
    .locator('[data-view-id="view-calendar"]')
    .locator(".panel-header h2");
  await origin.scrollIntoViewIfNeeded();
  const from = await origin.boundingBox();
  const to = await list.boundingBox();
  const grid = await page.locator(".views-grid").boundingBox();
  if (!from || !to || !grid) throw new Error("View coordinates are missing");
  await page.mouse.move(from.x + 20, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 32, from.y + from.height / 2, { steps: 3 });
  // Low on the list, clear of the page's auto-scroll near the top edge.
  const over = { x: to.x + 30, y: to.y + to.height - 40 };
  await page.mouse.move(over.x, over.y, { steps: 15 });
  await expect.poll(ids).toEqual(["view-calendar", "view-list", "view-board"]);
  // A touch out of the panels (a touch screen laptop) while the mouse holds.
  await page.evaluate(
    ({ x, y }) => {
      const touch = new Touch({
        identifier: 7,
        target: document.body,
        clientX: x,
        clientY: y,
      });
      for (const type of ["touchstart", "touchmove", "touchend"]) {
        const touches = type === "touchend" ? [] : [touch];
        window.dispatchEvent(
          new TouchEvent(type, {
            touches,
            changedTouches: [touch],
            bubbles: true,
          }),
        );
      }
    },
    { x: grid.x - 60, y: over.y },
  );
  await page.waitForTimeout(200);
  expect(await ids()).toEqual(["view-calendar", "view-list", "view-board"]);
  await page.mouse.up();
  await expect(page.locator(".view-drag-preview")).toHaveCount(0);
  await expect.poll(ids).toEqual(["view-calendar", "view-list", "view-board"]);
  await expect
    .poll(async () =>
      (await client().snapshot()).layout.views.map((view) => view.id),
    )
    .toEqual(["view-calendar", "view-list", "view-board"]);
});

test("panels grown mid-drag for another reason count as over them at once", async ({
  page,
}) => {
  // Tall enough for the panels and the grown board to stay on screen: no
  // auto-scroll near an edge moves them under the pointer.
  await page.setViewportSize({ width: 1600, height: 2000 });
  await page.goto("/");
  const ids = () =>
    page
      .locator(".views-grid > .view-panel")
      .evaluateAll((nodes) => nodes.map((node) => node.dataset.viewId));
  await expect.poll(ids).toEqual(["view-list", "view-board", "view-calendar"]);
  const list = page.locator('[data-view-id="view-list"]');
  const board = page.locator('[data-view-id="view-board"]');
  const origin = page
    .locator('[data-view-id="view-calendar"]')
    .locator(".panel-header h2");
  await origin.scrollIntoViewIfNeeded();
  const from = await origin.boundingBox();
  const to = await list.boundingBox();
  if (!from || !to) throw new Error("View coordinates are missing");
  await page.mouse.move(from.x + 20, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 32, from.y + from.height / 2, { steps: 3 });
  // Low on the list, clear of the page's auto-scroll near the top edge.
  await page.mouse.move(to.x + 30, to.y + to.height - 40, { steps: 15 });
  await expect.poll(ids).toEqual(["view-calendar", "view-list", "view-board"]);
  const before = await page.locator(".views-grid").boundingBox();
  if (!before) throw new Error("View coordinates are missing");
  // The board, now alone in the last row, grows (as when its tasks load)
  // without any change of order.
  await board.evaluate((node) => {
    node.style.minHeight = `${node.getBoundingClientRect().height + 300}px`;
  });
  const grown = await board.boundingBox();
  if (!grown) throw new Error("View coordinates are missing");
  expect(grown.y + grown.height).toBeGreaterThan(
    before.y + before.height + 200,
  );
  // Past the panels' old bottom, on the left of the grown board: the
  // calendar goes before it.
  await page.mouse.move(grown.x + 30, before.y + before.height + 80, {
    steps: 15,
  });
  await expect.poll(ids).toEqual(["view-list", "view-calendar", "view-board"]);
  await page.mouse.up();
  await expect(page.locator(".view-drag-preview")).toHaveCount(0);
  await expect
    .poll(async () =>
      (await client().snapshot()).layout.views.map((view) => view.id),
    )
    .toEqual(["view-list", "view-calendar", "view-board"]);
});

test("letting go while a new order is still being drawn saves the place under the pointer", async ({
  page,
}) => {
  // Tall enough for the panels to stay on screen: the drag's auto-scroll
  // near an edge never moves them under the pointer.
  await page.setViewportSize({ width: 1600, height: 2000 });
  await page.goto("/");
  const ids = () =>
    page
      .locator(".views-grid > .view-panel")
      .evaluateAll((nodes) => nodes.map((node) => node.dataset.viewId));
  await expect.poll(ids).toEqual(["view-list", "view-board", "view-calendar"]);
  const origin = page
    .locator('[data-view-id="view-calendar"]')
    .locator(".panel-header h2");
  await origin.scrollIntoViewIfNeeded();
  const from = await origin.boundingBox();
  if (!from) throw new Error("View coordinates are missing");
  await page.mouse.move(from.x + 20, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 32, from.y + from.height / 2, { steps: 3 });
  await expect(page.locator(".view-drag-preview")).toBeVisible();
  // Over the list's left half, the calendar is asked to go first. On the
  // same frame, before that order is drawn, the pointer moves on to the
  // board's left half and is let go there. Both places are read on the page
  // right then, as the page may have scrolled during the drag.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const rect = (id: string) => {
          const panel = document.querySelector(`[data-view-id="${id}"]`);
          if (!panel) throw new Error(`${id} is missing`);
          return panel.getBoundingClientRect();
        };
        const list = rect("view-list");
        const board = rect("view-board");
        // Low in the row, clear of the auto-scroll near the screen's edges.
        const y = Math.max(
          Math.max(list.top, board.top, 0) + 80,
          Math.min(list.bottom, board.bottom, window.innerHeight - 120) - 40,
        );
        const fire = (type: string, x: number) =>
          document.dispatchEvent(
            new MouseEvent(type, {
              bubbles: true,
              cancelable: true,
              clientX: x,
              clientY: y,
              buttons: type === "mouseup" ? 0 : 1,
            }),
          );
        fire("mousemove", list.left + 30);
        // Runs after the drag's own frame, which asked for the new order.
        requestAnimationFrame(() => {
          fire("mousemove", board.left + 30);
          fire("mouseup", board.left + 30);
          resolve();
        });
      }),
  );
  await expect(page.locator(".view-drag-preview")).toHaveCount(0);
  // The calendar takes the place under the pointer as let go (before the
  // board), not the one asked for a frame earlier (before the list).
  await expect.poll(ids).toEqual(["view-list", "view-calendar", "view-board"]);
  await expect
    .poll(async () =>
      (await client().snapshot()).layout.views.map((view) => view.id),
    )
    .toEqual(["view-list", "view-calendar", "view-board"]);
});

test("going offline mid-drag puts the views back at once and letting go saves nothing", async ({
  page,
  context,
}) => {
  await page.goto("/");
  const ids = () =>
    page
      .locator(".views-grid > .view-panel")
      .evaluateAll((nodes) => nodes.map((node) => node.dataset.viewId));
  await expect.poll(ids).toEqual(["view-list", "view-board", "view-calendar"]);
  const before = (await client().snapshot()).layoutVersion;
  const list = page.locator('[data-view-id="view-list"]');
  const origin = page
    .locator('[data-view-id="view-calendar"]')
    .locator(".panel-header h2");
  await origin.scrollIntoViewIfNeeded();
  const from = await origin.boundingBox();
  const to = await list.boundingBox();
  if (!from || !to) throw new Error("View coordinates are missing");
  await page.mouse.move(from.x + 20, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 32, from.y + from.height / 2, { steps: 3 });
  await page.mouse.move(to.x + 30, to.y + to.height / 2, { steps: 15 });
  await expect.poll(ids).toEqual(["view-calendar", "view-list", "view-board"]);
  await context.setOffline(true);
  // Back to the saved order while still held, and told why.
  await expect.poll(ids).toEqual(["view-list", "view-board", "view-calendar"]);
  await expect(page.getByText("編集できない状態になったため")).toBeVisible();
  await expect(page.locator(".view-drag-preview")).toContainText(
    "いまは並び替えできません",
  );
  await page.mouse.move(to.x + 40, to.y + to.height / 2, { steps: 5 });
  await expect.poll(ids).toEqual(["view-list", "view-board", "view-calendar"]);
  await page.mouse.up();
  await context.setOffline(false);
  await expect(page.locator(".view-drag-preview")).toHaveCount(0);
  await expect.poll(ids).toEqual(["view-list", "view-board", "view-calendar"]);
  expect((await client().snapshot()).layoutVersion).toBe(before);
});

test("a view removed on another device mid-drag stops the drag and letting go saves nothing more", async ({
  page,
}) => {
  await page.goto("/");
  const ids = () =>
    page
      .locator(".views-grid > .view-panel")
      .evaluateAll((nodes) => nodes.map((node) => node.dataset.viewId));
  await expect.poll(ids).toEqual(["view-list", "view-board", "view-calendar"]);
  const list = page.locator('[data-view-id="view-list"]');
  const origin = page
    .locator('[data-view-id="view-calendar"]')
    .locator(".panel-header h2");
  await origin.scrollIntoViewIfNeeded();
  const from = await origin.boundingBox();
  const to = await list.boundingBox();
  if (!from || !to) throw new Error("View coordinates are missing");
  await page.mouse.move(from.x + 20, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 32, from.y + from.height / 2, { steps: 3 });
  await page.mouse.move(to.x + 30, to.y + to.height / 2, { steps: 15 });
  await expect.poll(ids).toEqual(["view-calendar", "view-list", "view-board"]);
  // Another device takes the board away.
  await saveLayout({
    ...DEFAULT_LAYOUT,
    views: DEFAULT_LAYOUT.views.filter((view) => view.id !== "view-board"),
  });
  await expect.poll(ids).toEqual(["view-list", "view-calendar"]);
  await expect(
    page.getByText("ほかの端末でビューが増えたか減ったため"),
  ).toBeVisible();
  await expect(page.locator(".view-drag-preview")).toContainText(
    "いまは並び替えできません",
  );
  const after = (await client().snapshot()).layoutVersion;
  await page.mouse.move(to.x + 40, to.y + to.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator(".view-drag-preview")).toHaveCount(0);
  await expect.poll(ids).toEqual(["view-list", "view-calendar"]);
  expect((await client().snapshot()).layoutVersion).toBe(after);
});

test("today's circle leaves a holiday's name readable", async ({ page }) => {
  // The clock is installed for every test; only move it to the holiday.
  await page.clock.setFixedTime(new Date("2026-11-23T03:00:00Z"));
  await page.goto("/");
  const calendar = page.locator('[data-view-id="view-calendar"]');
  await calendar.scrollIntoViewIfNeeded();
  const today = calendar.locator(".fc-day-today.calendar-holiday");
  await expect(today).toHaveCount(1);
  const name = today.locator(".calendar-holiday-name");
  await expect(name).toHaveText("勤労感謝の日");
  const box = await name.boundingBox();
  // Wider than the 28px circle: the name is not squeezed inside it.
  expect(box?.width ?? 0).toBeGreaterThan(28);
  await shot(page, "web-holiday-today");
});
