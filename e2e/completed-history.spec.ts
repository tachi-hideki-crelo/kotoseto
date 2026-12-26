import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { expect, type Page, test } from "@playwright/test";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import { DEFAULT_LAYOUT, type Layout } from "../packages/shared/src/index";

const screenshots = "output/completed-history-tabs/2026-10-10";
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
let originalLayout: Layout;
let created: { id: string; version: number }[];
async function saveLayout(layout: Layout) {
  const api = client();
  const snapshot = await api.snapshot();
  await api.layout.save({
    workspaceId: "workspace-main",
    version: snapshot.layoutVersion,
    layout,
    operationId: crypto.randomUUID(),
  });
}
test.beforeEach(async () => {
  created = [];
  originalLayout = (await client().snapshot()).layout;
  await saveLayout({ ...DEFAULT_LAYOUT, theme: "light" });
});
test.afterEach(async () => {
  for (let index = 0; index < created.length; index += 6)
    await Promise.all(
      created
        .slice(index, index + 6)
        .map((task) =>
          client().tasks.delete({ ...task, operationId: crypto.randomUUID() }),
        ),
    );
  await saveLayout(originalLayout);
});
async function setup(count = 1) {
  const api = client();
  const project = await api.projects.create({
    workspaceId: "workspace-main",
    name: "完了履歴の確認",
    description: "過去の仕事を振り返りながら、次の一歩へ。",
    color: "#9580cf",
    operationId: crypto.randomUUID(),
  });
  const fields = {
    projectId: project.id,
    title: "",
    description: "完了履歴からも詳細を確認できます。",
    status: "done" as const,
    priority: "medium" as const,
    assigneeId: "demo-owner",
    dueDate: null,
    dueAt: null,
    attachmentIds: [],
  };
  const ids: string[] = [];
  for (let index = 0; index < count; index++) {
    const result = await api.tasks.create({
      ...fields,
      title: `完了履歴 ${String(index + 1).padStart(3, "0")}`,
      operationId: crypto.randomUUID(),
    });
    ids.push(result.id);
    created.push({ id: result.id, version: 1 });
  }
  const pending = await api.tasks.create({
    ...fields,
    title: "いま進めるタスク",
    status: "in_progress",
    operationId: crypto.randomUUID(),
  });
  created.push({ id: pending.id, version: 1 });
  return { api, project, ids };
}
async function login(page: Page, projectId: string) {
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
  await expect(historyTab(page)).toBeVisible();
}
const history = (page: Page) => page.locator(".completed-history");
const historyTab = (page: Page) =>
  page
    .locator(".content-tabs")
    .getByRole("button", { name: "過去のタスク", exact: true });
async function expand(page: Page) {
  await historyTab(page).click();
  await expect(historyTab(page)).toHaveAttribute("aria-pressed", "true");
  await expect(
    history(page).locator(".completed-history-item").first(),
  ).toBeVisible();
}
async function scrollBottom(page: Page) {
  await history(page)
    .locator(".completed-history-scroll")
    .evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
}
async function noOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(
    await history(page).evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true);
  expect(
    await page
      .locator(".content-tabs")
      .evaluate((element) => element.scrollWidth <= element.clientWidth),
  ).toBe(true);
}

test("history loads only on opening, pages on scroll, retries without losing rows and reopens an older task", async ({
  page,
}) => {
  test.setTimeout(120000);
  const { api, project, ids } = await setup(107);
  await saveLayout({
    ...DEFAULT_LAYOUT,
    theme: "light",
    completedTaskVisibility: "immediate",
  });
  let requests = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/api/rpc/tasks/history")) requests++;
  });
  // The initial socket subscriptions reconcile the workspace once. Complete
  // that read before measuring the history tab's own request count.
  let snapshots = 0;
  const initialSync = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/rpc/snapshot") &&
      response.ok() &&
      ++snapshots === 2,
  );
  await login(page, project.id);
  await (await initialSync).finished();
  await expect(page.locator(".sync-state")).toHaveText("同期済み");
  expect(requests).toBe(0);
  await expect(page.locator(".task-row")).toHaveCount(1);
  await expect(page.locator(".overview-all > strong")).toHaveText("108");
  await expect(page.locator(".overview-completed > strong")).toHaveText("107");
  await expect(history(page)).toHaveCount(0);
  await expect(historyTab(page)).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".content-tabs > button")).toHaveText([
    "タスクビュー",
    "チャット",
    "過去のタスク",
    "メモ",
  ]);
  await expand(page);
  await expect(page.locator(".view-panel")).toHaveCount(0);
  await expect(history(page).locator(".completed-history-notice")).toHaveText(
    "タスク保存期間は完了から1年間です。1年を過ぎたタスクは、古い順にチーム全員の共有データから削除されます。",
  );
  await expect(history(page).locator(".completed-history-item")).toHaveCount(
    50,
  );
  expect(requests).toBe(1);
  expect(
    (await api.snapshot({ completedHistory: true })).tasks.some(
      (task) => task.id === ids[0],
    ),
  ).toBe(false);
  await history(page).screenshot({
    path: `${screenshots}/history-panel.png`,
    animations: "disabled",
  });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: `${screenshots}/desktop.png`,
    fullPage: true,
    animations: "disabled",
  });
  let failNext = true;
  await page.route("**/api/rpc/tasks/history", (route) => {
    if (failNext && route.request().postData()?.includes("cursor")) {
      failNext = false;
      return route.fulfill({
        status: 503,
        contentType: "application/json",
        body: '{"message":"Local test failure"}',
      });
    }
    return route.continue();
  });
  await scrollBottom(page);
  await expect(history(page).getByRole("alert")).toContainText(
    "続きの履歴を読み込めませんでした",
  );
  await expect(history(page).locator(".completed-history-item")).toHaveCount(
    50,
  );
  await history(page)
    .getByRole("button", { name: "続きを再読み込み", exact: true })
    .click();
  await expect(history(page).locator(".completed-history-item")).toHaveCount(
    100,
  );
  await expect(page.locator(".overview-completed > strong")).toHaveText("107");
  await scrollBottom(page);
  await expect(history(page).locator(".completed-history-item")).toHaveCount(
    107,
  );
  const loaded = await history(page)
    .locator(".completed-history-task > strong")
    .allTextContents();
  expect(new Set(loaded).size).toBe(107);
  await history(page)
    .getByRole("button", { name: "完了履歴 001の詳細を開く", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "タスクの詳細",
    exact: true,
  });
  await expect(dialog.getByLabel("タスク名", { exact: true })).toHaveValue(
    "完了履歴 001",
  );
  await dialog
    .getByLabel("ステータス", { exact: true })
    .selectOption("in_progress");
  await dialog.getByRole("button", { name: "変更を保存", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const reopened = created.find((task) => task.id === ids[0]);
  if (!reopened) throw new Error("Missing local test task");
  reopened.version = 2;
  await expect(page.locator(".overview-completed > strong")).toHaveText("106");
  await expect(
    history(page).getByRole("button", {
      name: "完了履歴 001の詳細を開く",
      exact: true,
    }),
  ).toHaveCount(0);
  await page
    .locator(".content-tabs")
    .getByRole("button", { name: "タスクビュー", exact: true })
    .click();
  await expect(history(page)).toHaveCount(0);
  await expect(
    page.locator(".task-row").filter({ hasText: "完了履歴 001" }),
  ).toHaveCount(1);
  await page
    .locator(".content-tabs")
    .getByRole("button", { name: /チャット/ })
    .click();
  await expect(page.locator(".chat-layout")).toBeVisible();
  await expect(history(page)).toHaveCount(0);
});

test("initial history failures can be retried and offline history requires a connection", async ({
  page,
  context,
}) => {
  const { project } = await setup();
  await login(page, project.id);
  await page.route("**/api/rpc/tasks/history", (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: '{"message":"Local test failure"}',
    }),
  );
  await historyTab(page).click();
  await expect(history(page).getByRole("alert")).toContainText(
    "履歴を読み込めませんでした",
  );
  await page.unroute("**/api/rpc/tasks/history");
  await history(page)
    .getByRole("button", { name: "再読み込み", exact: true })
    .click();
  await expect(history(page).locator(".completed-history-item")).toHaveCount(1);
  await context.setOffline(true);
  await expect(history(page)).toContainText(
    "過去の履歴はオンラインで確認できます",
  );
  await expect(history(page).locator(".completed-history-item")).toHaveCount(0);
  await expect(
    history(page).getByRole("textbox", { name: "完了履歴を検索", exact: true }),
  ).toBeDisabled();
  await context.setOffline(false);
  await expect(history(page).locator(".completed-history-item")).toHaveCount(1);
});

test("history stays scoped, searches older titles and fits mobile and dark screens", async ({
  page,
}) => {
  const { project } = await setup(2);
  const other = await setup();
  await login(page, project.id);
  await expand(page);
  await expect(history(page).locator(".completed-history-item")).toHaveCount(2);
  await history(page)
    .getByRole("textbox", { name: "完了履歴を検索", exact: true })
    .fill("002");
  await history(page)
    .getByRole("button", { name: "検索", exact: true })
    .click();
  await expect(history(page).locator(".completed-history-item")).toHaveCount(1);
  await expect(history(page)).toContainText("完了履歴 002");
  await history(page)
    .getByRole("textbox", { name: "完了履歴を検索", exact: true })
    .fill("見つからない履歴");
  await history(page)
    .getByRole("button", { name: "検索", exact: true })
    .click();
  await expect(history(page)).toContainText(
    "検索に一致する完了タスクはありません",
  );
  await history(page)
    .getByRole("textbox", { name: "完了履歴を検索", exact: true })
    .fill("");
  await history(page)
    .getByRole("button", { name: "検索", exact: true })
    .click();
  await expect(history(page).locator(".completed-history-item")).toHaveCount(2);
  for (const width of [1440, 768, 390, 360]) {
    await page.setViewportSize({ width, height: 1000 });
    await noOverflow(page);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: `${screenshots}/mobile.png`,
    fullPage: true,
    animations: "disabled",
  });
  await saveLayout({ ...DEFAULT_LAYOUT, theme: "dark" });
  await expect(page.locator("html")).toHaveClass(/dark/);
  await noOverflow(page);
  await page.screenshot({
    path: `${screenshots}/mobile-dark.png`,
    fullPage: true,
    animations: "disabled",
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({
    path: `${screenshots}/desktop-dark.png`,
    fullPage: true,
    animations: "disabled",
  });
  await page.goto(`/?project=${other.project.id}`);
  await expand(page);
  await expect(history(page).locator(".completed-history-item")).toHaveCount(1);
});

test("an older task opened from a direct link fetches details and reports a failed fetch", async ({
  page,
}) => {
  const { api, project, ids } = await setup(51);
  expect(
    (await api.snapshot({ completedHistory: true })).tasks.some(
      (task) => task.id === ids[0],
    ),
  ).toBe(false);
  await login(page, project.id);
  await page.route("**/api/rpc/tasks/get", (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: '{"message":"Local test failure"}',
    }),
  );
  await page.goto(`/?project=${project.id}&task=${ids[0]}`);
  const dialog = page.getByRole("dialog", {
    name: "タスクの詳細",
    exact: true,
  });
  await expect(dialog.getByRole("alert")).toContainText(
    "タスクを開けませんでした",
  );
  await page.unroute("**/api/rpc/tasks/get");
  await dialog.getByRole("button", { name: "再読み込み", exact: true }).click();
  await expect(dialog.getByLabel("タスク名", { exact: true })).toHaveValue(
    "完了履歴 001",
  );
  await dialog
    .getByLabel("タスク名", { exact: true })
    .fill("入力中の下書きを保持");
  // The app also fetches again by itself, and the button is gone once that
  // works. So the fetches fail until the button has been pressed.
  await page.evaluate(() =>
    document.addEventListener(
      "click",
      (event) => {
        const button = (event.target as Element).closest("button");
        if (button?.textContent?.trim() === "詳細を再読み込み")
          document.body.dataset.reloadPressed = "true";
      },
      true,
    ),
  );
  await page.route("**/api/rpc/tasks/get", async (route) =>
    (await page.evaluate(() => document.body.dataset.reloadPressed))
      ? route.continue()
      : route.fulfill({
          status: 503,
          contentType: "application/json",
          body: '{"message":"Local test failure"}',
        }),
  );
  const { task, attachments } = await api.tasks.get({ id: ids[0] as string });
  await api.tasks.update({
    ...task,
    attachmentIds: attachments.map((attachment) => attachment.id),
    description: "別の画面から更新",
    operationId: crypto.randomUUID(),
  });
  const saved = created.find((item) => item.id === task.id);
  if (saved) saved.version++;
  await expect(dialog.getByRole("alert")).toContainText("入力内容は保持");
  await expect(dialog.getByLabel("タスク名", { exact: true })).toHaveValue(
    "入力中の下書きを保持",
  );
  await expect(dialog.getByLabel("タスク名", { exact: true })).toBeDisabled();
  await dialog
    .getByRole("button", { name: "詳細を再読み込み", exact: true })
    .click();
  await expect(dialog.getByLabel("タスク名", { exact: true })).toBeEnabled();
  await expect(dialog.getByLabel("タスク名", { exact: true })).toHaveValue(
    "入力中の下書きを保持",
  );
  await page.context().setOffline(true);
  await expect(dialog.getByLabel("タスク名", { exact: true })).toBeDisabled();
  await expect(dialog.getByLabel("タスク名", { exact: true })).toHaveValue(
    "入力中の下書きを保持",
  );
  await page.context().setOffline(false);
  await expect(dialog.getByLabel("タスク名", { exact: true })).toBeEnabled();
  await dialog.getByRole("button", { name: "閉じる", exact: true }).click();
});
