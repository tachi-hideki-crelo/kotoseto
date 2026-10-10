import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { AppRouterClient } from "../packages/api/src/routers/index";

const screenshots = "output/board-drag/2026-10-10";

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

async function setup(page: Page) {
  const api = client();
  const project = await api.projects.create({
    workspaceId: "workspace-main",
    name: "カードの移動確認",
    description: "ドラッグ中の表示とカードの操作を確認します。",
    color: "#9580cf",
    operationId: crypto.randomUUID(),
  });
  const fields = {
    description: "カードの説明やタイトルから、そのまま移動できます。",
    status: "todo" as const,
    priority: "medium" as const,
    assigneeId: "demo-owner",
    dueDate: null,
    dueAt: null,
    attachmentIds: [],
    projectId: project.id,
  };
  const title = "ページのデザインを確認する";
  const task = {
    ...(await api.tasks.create({
      ...fields,
      title,
      operationId: crypto.randomUUID(),
    })),
    title,
  };
  await api.tasks.create({
    ...fields,
    title: "進行中のタスク",
    status: "in_progress",
    operationId: crypto.randomUUID(),
  });
  await api.tasks.create({
    ...fields,
    title: "完了したタスク",
    status: "done",
    operationId: crypto.randomUUID(),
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
  await page.goto(`/?project=${project.id}`);
  const board = page.locator(".view-board").first();
  const card = board.locator(".task-card").filter({ hasText: task.title });
  await expect(card).toHaveCount(1);
  await board.scrollIntoViewIfNeeded();
  return { api, task, board, card };
}

async function startDrag(page: Page, origin: Locator) {
  await origin.scrollIntoViewIfNeeded();
  const box = await origin.boundingBox();
  if (!box) throw new Error("The task card has no drag coordinates");
  const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 10, start.y, { steps: 3 });
  await expect(page.locator(".task-drag-preview")).toBeVisible();
  return start;
}

async function moveOver(page: Page, column: Locator) {
  const box = await column.boundingBox();
  if (!box) throw new Error("The destination column has no coordinates");
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(point.x, point.y, { steps: 12 });
  await expect(column).toHaveClass(/is-over/);
}

async function expectAboveBoard(page: Page, title: string) {
  const preview = page.locator(".task-drag-preview");
  await expect(preview).toBeVisible();
  await expect(preview).toContainText(title);
  // Check the browser's stacking/clipping at the visible card's center. Restore
  // its normal pointer transparency immediately so dropping still hits the board.
  expect(
    await preview.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const point = {
        x: Math.min(innerWidth - 2, Math.max(2, rect.left + rect.width / 2)),
        y: Math.min(innerHeight - 2, Math.max(2, rect.top + rect.height / 2)),
      };
      const previous = element.style.pointerEvents;
      try {
        element.style.pointerEvents = "auto";
        return element.contains(document.elementFromPoint(point.x, point.y));
      } finally {
        element.style.pointerEvents = previous;
      }
    }),
  ).toBe(true);
}

async function liftWithKeyboard(page: Page, handle: Locator, board: Locator) {
  await handle.focus();
  await page.keyboard.press("Space");
  await expect(page.locator(".task-drag-preview")).toBeVisible();
  await expect(board.locator(".board-todo")).toHaveClass(/is-over/);
  // The keyboard sensor attaches its document listener after the lift key ends.
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
}

test("the whole task card stays above destination cards and saves its new status", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const { api, task, board, card } = await setup(page);
  const originalBox = await card.boundingBox();
  await startDrag(page, card.locator(".card-description"));
  await moveOver(page, board.locator(".board-in_progress"));
  await expectAboveBoard(page, task.title);
  const previewBox = await page.locator(".task-drag-preview").boundingBox();
  expect(previewBox?.width).toBeCloseTo(originalBox?.width ?? 0, 1);
  await page.screenshot({ path: `${screenshots}/desktop-drag.png` });
  await page.mouse.up();
  await expect(page.locator(".task-drag-preview")).toHaveCount(0);
  await expect(
    board
      .locator(".board-in_progress .task-card")
      .filter({ hasText: task.title }),
  ).toHaveCount(1);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.reload();
  await expect(
    board
      .locator(".board-in_progress .task-card")
      .filter({ hasText: task.title }),
  ).toHaveCount(1);
  await startDrag(
    page,
    card.getByRole("button", { name: task.title, exact: true }),
  );
  await moveOver(page, board.locator(".board-done"));
  await expectAboveBoard(page, task.title);
  await page.mouse.up();
  await expect(card).toHaveClass(/task-done/);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect
    .poll(async () => (await api.tasks.get({ id: task.id })).task.status)
    .toBe("done");
  await page.screenshot({ path: `${screenshots}/desktop-dropped.png` });
  expect(errors).toEqual([]);
});

test("card clicks, completion, keyboard movement, cancel and offline restrictions remain usable", async ({
  page,
  context,
}) => {
  const { api, task, board, card } = await setup(page);
  await card.getByRole("button", { name: task.title, exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.locator(".task-drag-preview")).toHaveCount(0);
  await page.getByRole("button", { name: "閉じる", exact: true }).click();
  await card
    .getByRole("button", { name: `${task.title}を完了にする`, exact: true })
    .click();
  await expect(card).toHaveClass(/task-done/);
  await expect(page.locator(".task-drag-preview")).toHaveCount(0);
  await card
    .getByRole("button", { name: `${task.title}を未着手に戻す`, exact: true })
    .click();
  await expect(
    board.locator(".board-todo .task-card").filter({ hasText: task.title }),
  ).toHaveCount(1);
  const handle = card.getByRole("button", {
    name: `${task.title}を移動`,
    exact: true,
  });
  await liftWithKeyboard(page, handle, board);
  await page.keyboard.press("ArrowRight");
  await expect(board.locator(".board-in_progress")).toHaveClass(/is-over/);
  await page.keyboard.press("Escape");
  await expect(page.locator(".task-drag-preview")).toHaveCount(0);
  await expect
    .poll(async () => (await api.tasks.get({ id: task.id })).task.status)
    .toBe("todo");
  await liftWithKeyboard(page, handle, board);
  await page.keyboard.press("ArrowRight");
  await expect(board.locator(".board-in_progress")).toHaveClass(/is-over/);
  await page.keyboard.press("Space");
  await expect(
    board
      .locator(".board-in_progress .task-card")
      .filter({ hasText: task.title }),
  ).toHaveCount(1);
  await startDrag(page, card.locator(".card-footer"));
  await moveOver(page, board.locator(".board-done"));
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(page.locator(".task-drag-preview")).toHaveCount(0);
  await expect
    .poll(async () => (await api.tasks.get({ id: task.id })).task.status)
    .toBe("in_progress");
  await context.setOffline(true);
  await expect(page.locator(".offline-banner")).toBeVisible();
  await expect(handle).toBeDisabled();
  const box = await card.locator(".card-description").boundingBox();
  if (!box) throw new Error("The offline task has no coordinates");
  await page.mouse.move(box.x + 15, box.y + 10);
  await page.mouse.down();
  await page.mouse.move(box.x + 60, box.y + 10, { steps: 4 });
  await page.mouse.up();
  await expect(page.locator(".task-drag-preview")).toHaveCount(0);
  await context.setOffline(false);
  await expect(handle).toBeEnabled();
  await expect
    .poll(async () => (await api.tasks.get({ id: task.id })).task.status)
    .toBe("in_progress");
});

for (const width of [390, 360])
  test(`drag stays visible while the phone board scrolls at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const { api, task, board, card } = await setup(page);
    const grid = board.locator(".board-grid");
    await startDrag(page, card.locator(".card-description"));
    const bounds = await grid.boundingBox();
    if (!bounds) throw new Error("The phone board has no coordinates");
    await page.mouse.move(bounds.x + bounds.width - 10, bounds.y + 130, {
      steps: 12,
    });
    await expect
      .poll(() => grid.evaluate((element) => element.scrollLeft))
      .toBeGreaterThan(50);
    const destination = board.locator(".board-done");
    await expect
      .poll(() =>
        grid.evaluate(
          (element) =>
            element.scrollLeft >= element.scrollWidth - element.clientWidth - 2,
        ),
      )
      .toBe(true);
    await moveOver(page, destination);
    await expect(destination).toHaveClass(/is-over/);
    await expectAboveBoard(page, task.title);
    await page.screenshot({ path: `${screenshots}/mobile-${width}-drag.png` });
    await page.mouse.up();
    await expect(page.locator(".task-drag-preview")).toHaveCount(0);
    await expect(
      destination.locator(".task-card").filter({ hasText: task.title }),
    ).toHaveCount(1);
    await expect
      .poll(async () => (await api.tasks.get({ id: task.id })).task.status)
      .toBe("done");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  });
