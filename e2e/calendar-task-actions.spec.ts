import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { expect, type Page, test } from "@playwright/test";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import {
  DEFAULT_LAYOUT,
  type Layout,
  type TaskFields,
  tokyoDate,
  viewSelections,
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
let original: Layout, projectId: string, projectName: string, created: string[];
const date = tokyoDate();
async function saveLayout(layout: Layout) {
  const snapshot = await client().snapshot();
  await client().layout.save({
    workspaceId: "workspace-main",
    version: snapshot.layoutVersion,
    layout: {
      ...layout,
      views: layout.views.map((view) => ({ ...view, ...viewSelections(view) })),
    },
    operationId: crypto.randomUUID(),
  });
}
async function create(fields: Partial<TaskFields> = {}) {
  const result = await client().tasks.create({
    projectId,
    title: `テスト ${crypto.randomUUID()}`,
    description: "",
    status: "todo",
    priority: "high",
    assigneeId: "demo-owner",
    dueDate: date,
    dueAt: null,
    attachmentIds: [],
    ...fields,
    operationId: crypto.randomUUID(),
  });
  created.push(result.id);
  return result.id;
}
async function login(page: Page, home = false) {
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: "demo-owner",
      url: test.info().project.use.baseURL ?? "http://127.0.0.1:8821",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.goto(home ? "/" : `/?project=${projectId}`);
  await expect(
    page.getByRole("button", {
      name: "すべてのタスクの詳細を見る",
      exact: true,
    }),
  ).toBeVisible();
}
test.beforeEach(async () => {
  original = (await client().snapshot()).layout;
  created = [];
  projectName = `日別テスト ${crypto.randomUUID().slice(0, 8)}`;
  projectId = (
    await client().projects.create({
      workspaceId: "workspace-main",
      name: projectName,
      color: "#9580cf",
      emoji: "🎨",
      operationId: crypto.randomUUID(),
    })
  ).id;
  await saveLayout({ ...DEFAULT_LAYOUT, theme: "light" });
});
test.afterEach(async () => {
  for (const id of created) {
    const result = await client().tasks.get({ id });
    await client().tasks.delete({
      id,
      version: result.task.version,
      operationId: crypto.randomUUID(),
    });
  }
  await saveLayout(original);
});

test("calendar dates open their tasks and add a task with that date prefilled", async ({
  page,
}) => {
  await create({ title: "この日の予定" });
  await login(page);
  const calendar = page.getByRole("region", {
    name: "カレンダー",
    exact: true,
  });
  await calendar
    .getByRole("button", { name: `${date}のタスクを見る`, exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("button", {
      name: "この日の予定の詳細を開く",
      exact: true,
    }),
  ).toBeVisible();
  await dialog
    .getByRole("button", { name: "この日にタスクを追加", exact: true })
    .click();
  await expect(page.getByLabel("期限の日付", { exact: true })).toHaveValue(
    date,
  );
  await expect(dialog.getByLabel("プロジェクト", { exact: true })).toHaveValue(
    projectId,
  );
  await page
    .getByLabel("タスク名", { exact: true })
    .fill("日付から追加したタスク");
  await page.getByRole("button", { name: "タスクを作成", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const saved = (await client().tasks.forDay({ date, projectId })).tasks.find(
    (task) => task.title === "日付から追加したタスク",
  );
  expect(saved?.dueDate).toBe(date);
  if (!saved) throw new Error("Task was not created for this day");
  created.push(saved.id);
  // Empty space within the date cell also opens the same day.
  await calendar
    .locator(`td[data-date="${date}"]`)
    .click({ position: { x: 4, y: 4 } });
  await expect(
    dialog.getByRole("button", {
      name: "日付から追加したタスクの詳細を開く",
      exact: true,
    }),
  ).toBeVisible();
});

test("summary, day list and task detail complete tasks without saving unrelated drafts", async ({
  page,
}) => {
  const id = await create({
    title: "完了操作を確認",
    description: "保存済みの内容",
  });
  await login(page);
  await page
    .getByRole("button", { name: "すべてのタスクの詳細を見る", exact: true })
    .click();
  const summary = page.getByRole("dialog", {
    name: "すべてのタスク",
    exact: true,
  });
  await summary
    .getByRole("button", { name: "完了操作を確認を完了にする", exact: true })
    .click();
  await expect(
    summary.getByRole("button", {
      name: "完了操作を確認を未着手に戻す",
      exact: true,
    }),
  ).toHaveAttribute("aria-pressed", "true");
  expect((await client().tasks.get({ id })).task.status).toBe("done");
  await summary
    .getByRole("button", { name: "完了操作を確認を未着手に戻す", exact: true })
    .click();
  await summary
    .getByRole("button", { name: "完了操作を確認の詳細を開く", exact: true })
    .click();
  const task = page.getByRole("dialog", { name: "タスクの詳細", exact: true });
  await task.getByLabel("説明", { exact: true }).fill("保存していない下書き");
  await task
    .getByRole("button", { name: "このタスクを完了する", exact: true })
    .click();
  await expect(
    task.getByRole("button", { name: "完了済み · 未着手に戻す", exact: true }),
  ).toBeVisible();
  expect((await client().tasks.get({ id })).task).toMatchObject({
    status: "done",
    description: "保存済みの内容",
  });
  await task.getByRole("button", { name: "閉じる", exact: true }).click();
  // Completing saved the status only; the typed description is still unsaved.
  await page
    .getByRole("dialog", { name: "未保存の変更", exact: true })
    .getByRole("button", { name: "保存せずに閉じる", exact: true })
    .click();
  await expect(task).toBeHidden();
  // Opening a task preserves the summary list underneath it.
  if (await summary.isVisible())
    await summary.getByRole("button", { name: "閉じる", exact: true }).click();
  await page
    .getByRole("region", { name: "カレンダー", exact: true })
    .getByRole("button", { name: `${date}のタスクを見る`, exact: true })
    .click();
  const day = page.getByRole("dialog");
  await day
    .getByRole("button", { name: "完了操作を確認を未着手に戻す", exact: true })
    .click();
  await expect(
    day.getByRole("button", {
      name: "完了操作を確認を完了にする",
      exact: true,
    }),
  ).toHaveAttribute("aria-pressed", "false");
});

test("multi-select filters persist, match tasks and show project color for timed calendar events", async ({
  page,
}) => {
  await create({ title: "日付タスク", priority: "medium" });
  await create({
    title: "日時タスク",
    priority: "high",
    status: "in_progress",
    dueDate: null,
    dueAt: `${date}T11:00:00+09:00`,
  });
  await create({ title: "絞り込み対象外", status: "done", priority: "low" });
  await login(page, true);
  await page
    .getByRole("button", { name: "タスク一覧の表示設定", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "ビューの設定",
    exact: true,
  });
  await dialog
    .getByRole("group", { name: "プロジェクト", exact: true })
    .getByRole("checkbox", { name: `🎨 ${projectName}`, exact: true })
    .check();
  const status = dialog.getByRole("group", { name: "ステータス", exact: true });
  await status.getByRole("checkbox", { name: "未着手", exact: true }).check();
  await status.getByRole("checkbox", { name: "進行中", exact: true }).check();
  const assignee = dialog.getByRole("group", { name: "担当者", exact: true });
  await assignee.getByRole("checkbox", { name: "自分", exact: true }).check();
  await assignee
    .getByRole("checkbox", { name: "未割り当て", exact: true })
    .check();
  const priority = dialog.getByRole("group", { name: "優先度", exact: true });
  await priority.getByRole("checkbox", { name: "高", exact: true }).check();
  await priority.getByRole("checkbox", { name: "中", exact: true }).check();
  const period = dialog.getByRole("group", { name: "期限の範囲", exact: true });
  await period.getByRole("checkbox", { name: "今日", exact: true }).check();
  await period.getByRole("checkbox", { name: "期限超過", exact: true }).check();
  await dialog.getByRole("button", { name: "設定を保存", exact: true }).click();
  const list = page.getByRole("region", { name: "タスク一覧", exact: true });
  await expect(list.locator(".task-row")).toHaveCount(2);
  await expect(list.getByText("絞り込み対象外", { exact: true })).toHaveCount(
    0,
  );
  await expect(list.locator(".task-row").first()).toHaveCSS(
    "border-left-color",
    "rgb(149, 128, 207)",
  );
  await expect(list.locator(".project-badge").first()).toContainText(
    `🎨${projectName}`,
  );
  const calendar = page.getByRole("region", {
    name: "カレンダー",
    exact: true,
  });
  await expect(
    calendar.locator(".fc-event").filter({ hasText: "日時タスク" }),
  ).toHaveCSS("background-color", "rgb(149, 128, 207)");
  await expect(
    calendar.locator(".fc-event").filter({ hasText: "日付タスク" }),
  ).toHaveCSS("background-color", "rgb(149, 128, 207)");
  await page.reload();
  await page
    .getByRole("button", { name: "タスク一覧の表示設定", exact: true })
    .click();
  await expect(
    dialog.getByRole("checkbox", { name: "進行中", exact: true }),
  ).toBeChecked();
  await expect(
    dialog
      .getByRole("group", { name: "優先度", exact: true })
      .getByRole("checkbox", { name: "中", exact: true }),
  ).toBeChecked();
  await expect(
    dialog
      .getByRole("group", { name: "期限の範囲", exact: true })
      .getByRole("checkbox", { name: "期限超過", exact: true }),
  ).toBeChecked();
});

test("project settings edit emoji and phone day details fit with tappable complete actions", async ({
  page,
}) => {
  await create({ title: "スマホの日別タスク" });
  await login(page);
  await expect(
    page.getByRole("button", { name: "メンバー", exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "プロジェクトの設定", exact: true })
    .click();
  const settings = page.getByRole("dialog", {
    name: "プロジェクトの設定",
    exact: true,
  });
  const emojiTrigger = settings.getByRole("button", {
    name: "プロジェクトの絵文字を選択",
    exact: true,
  });
  await expect(
    settings.getByRole("button", { name: "絵文字 🚀", exact: true }),
  ).toHaveCount(0);
  await emojiTrigger.click();
  await expect(emojiTrigger).toHaveAttribute("aria-expanded", "true");
  await settings
    .getByRole("button", { name: "絵文字 🎨", exact: true })
    .press("Escape");
  await expect(emojiTrigger).toBeFocused();
  await expect(settings).toBeVisible();
  await expect(emojiTrigger).toHaveAttribute("aria-expanded", "false");
  await emojiTrigger.click();
  await settings
    .getByRole("button", { name: "絵文字 🚀", exact: true })
    .click();
  await expect(emojiTrigger).toHaveText("🚀");
  await expect(
    settings.getByRole("button", { name: "絵文字 🚀", exact: true }),
  ).toHaveCount(0);
  await settings
    .getByRole("button", { name: "設定を保存", exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (await client().snapshot()).projects.find(
          (project) => project.id === projectId,
        )?.emoji,
    )
    .toBe("🚀");
  await settings.getByRole("button", { name: "閉じる", exact: true }).click();
  await expect(page.locator(".page-heading .project-emoji")).toHaveText("🚀");
  for (const copy of [
    "タスクも、スケジュールも。チームの今を、ひと目で。",
    "ゆっくり、着実に。",
    "今やることを整理して、自分のペースで進めましょう。",
  ])
    await expect(page.getByText(copy, { exact: true })).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page
    .getByRole("region", { name: "カレンダー", exact: true })
    .getByRole("button", { name: `${date}のタスクを見る`, exact: true })
    .click();
  const day = page.getByRole("dialog");
  await expect(
    day.getByRole("button", { name: "この日にタスクを追加", exact: true }),
  ).toBeVisible();
  expect(
    await day.evaluate((element) => element.scrollWidth <= element.clientWidth),
  ).toBe(true);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await day
    .getByRole("button", {
      name: "スマホの日別タスクを完了にする",
      exact: true,
    })
    .click();
  await expect(
    day.getByRole("button", {
      name: "スマホの日別タスクを未着手に戻す",
      exact: true,
    }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.screenshot({
    path: "output/calendar-task-actions/2026-10-11/mobile-day.png",
    fullPage: true,
  });
  await page.mouse.click(4, 4);
  await expect(day).toHaveCount(0);
});
