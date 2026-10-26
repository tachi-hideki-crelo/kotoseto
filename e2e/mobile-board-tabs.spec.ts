import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { expect, type Page, test } from "@playwright/test";
import type { AppRouterClient } from "../packages/api/src/routers/index";

test.use({
  viewport: { width: 375, height: 700 },
  hasTouch: true,
  isMobile: true,
});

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

async function open(page: Page, query = "") {
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: "demo-owner",
      url: test.info().project.use.baseURL ?? "http://127.0.0.1:8788",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.goto(`/${query}`);
}

test("board tasks need a long press on touch, so swiping scrolls without moving them", async ({
  page,
}) => {
  const api = client();
  const project = await api.projects.create({
    workspaceId: "workspace-main",
    name: "ボードの長押し確認",
    color: "#9580cf",
    operationId: crypto.randomUUID(),
  });
  const title = "長押しで動かすタスク";
  const task = await api.tasks.create({
    title,
    description: "",
    status: "todo",
    priority: "medium",
    assigneeId: "demo-owner",
    dueDate: null,
    dueAt: null,
    attachmentIds: [],
    projectId: project.id,
    operationId: crypto.randomUUID(),
  });
  await open(page, `?project=${project.id}`);
  const board = page.locator(".view-board").first();
  const card = board.locator(".task-card").filter({ hasText: title });
  await expect(card).toHaveCount(1);
  await card.scrollIntoViewIfNeeded();
  await expect(card).toHaveCSS("touch-action", "auto");

  const session = await page.context().newCDPSession(page);
  const touch = (
    type: "touchStart" | "touchMove" | "touchEnd",
    point?: { x: number; y: number },
  ) =>
    session.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: point ? [{ ...point, id: 1 }] : [],
    });
  const box = await card
    .locator(".card-description, .card-title")
    .first()
    .boundingBox();
  if (!box) throw new Error("The task card has no touch coordinates");
  const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };

  // A quick vertical swipe is a scroll, not a drag.
  await touch("touchStart", start);
  for (let step = 1; step <= 6; step++)
    await touch("touchMove", { x: start.x, y: start.y + step * 12 });
  await expect(page.locator(".task-drag-preview")).toHaveCount(0);
  await touch("touchEnd");
  await expect(page.locator(".task-drag-preview")).toHaveCount(0);
  expect((await api.tasks.get({ id: task.id })).task.status).toBe("todo");

  // Holding still past the delay lifts the card.
  await card.scrollIntoViewIfNeeded();
  const held = await card
    .locator(".card-description, .card-title")
    .first()
    .boundingBox();
  if (!held) throw new Error("The task card has no touch coordinates");
  const hold = { x: held.x + held.width / 2, y: held.y + held.height / 2 };
  await touch("touchStart", hold);
  await page.waitForTimeout(400);
  await touch("touchMove", { x: hold.x, y: hold.y + 4 });
  await expect(page.locator(".task-drag-preview")).toBeVisible();
  await touch("touchEnd");
});

for (const width of [320, 360, 375]) {
  test(`content tabs stay on one line at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 });
    await open(page);
    const tabs = page.locator(".content-tabs > button");
    await expect(tabs.filter({ hasText: "タスクビュー" })).toBeVisible();
    const count = await tabs.count();
    expect(count).toBeGreaterThanOrEqual(2);
    const bar = await page.locator(".content-tabs").boundingBox();
    for (let index = 0; index < count; index++) {
      const tab = tabs.nth(index);
      const rect = await tab.boundingBox();
      // A wrapped label has more than one client rect for its text node.
      const wrapped = await tab.evaluate((node) => {
        const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
        const wrappedLabels: string[] = [];
        for (let text = walker.nextNode(); text; text = walker.nextNode()) {
          const range = document.createRange();
          range.selectNodeContents(text);
          if (range.getClientRects().length > 1)
            wrappedLabels.push(text.textContent ?? "");
        }
        return wrappedLabels;
      });
      expect(wrapped).toEqual([]);
      expect(rect?.x ?? 0).toBeGreaterThanOrEqual(bar?.x ?? 0);
      expect((rect?.x ?? 0) + (rect?.width ?? 0)).toBeLessThanOrEqual(
        (bar?.x ?? 0) + (bar?.width ?? 0) + 1,
      );
    }
  });
}
