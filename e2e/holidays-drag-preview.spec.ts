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
  await page.setViewportSize({ width: 1600, height: 1000 });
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
