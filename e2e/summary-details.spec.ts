import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { expect, type Page, test } from "@playwright/test";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import {
  DEFAULT_LAYOUT,
  type Layout,
  SUMMARY_CARD_IDS,
  type SummaryCard,
  type TaskFields,
} from "../packages/shared/src/index";
import { openSettings } from "./settings-helper";

const labels: Record<SummaryCard, string> = {
  all: "すべてのタスク",
  today: "今日が期限",
  upcoming: "３日以内",
  overdue: "期限切れ",
  completed: "完了したタスク",
  progress: "チームの進捗",
  todo: "未着手",
  in_progress: "進行中",
};
const screenshots = "output/summary-status/2026-10-12/web-details";
const fields: TaskFields = {
  title: "",
  description: "一覧から個別のタスク詳細も確認できます。",
  status: "todo",
  priority: "medium",
  assigneeId: "demo-owner",
  dueDate: null,
  dueAt: null,
  attachmentIds: [],
};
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
  const snapshot = await api.snapshot({ summaryCardsVersion: 2 });
  await api.layout.save({
    workspaceId: "workspace-main",
    version: snapshot.layoutVersion,
    layout,
    summaryCardsVersion: 2,
    operationId: crypto.randomUUID(),
  });
}
test.beforeEach(async () => {
  created = [];
  originalLayout = (await client().snapshot({ summaryCardsVersion: 2 })).layout;
  await saveLayout({
    ...DEFAULT_LAYOUT,
    summaryCards: [...SUMMARY_CARD_IDS],
    theme: "light",
  });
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
async function project() {
  return (
    await client().projects.create({
      workspaceId: "workspace-main",
      name: "チームのデザイン制作",
      description: "やることを分かりやすく、チームで一歩ずつ。",
      color: "#9580cf",
      operationId: crypto.randomUUID(),
    })
  ).id;
}
async function create(
  projectId: string,
  task: Partial<TaskFields> & { title: string },
) {
  const result = await client().tasks.create({
    ...fields,
    ...task,
    projectId,
    operationId: crypto.randomUUID(),
  });
  created.push({ id: result.id, version: 1 });
  return result.id;
}
async function login(page: Page, projectId: string) {
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: "demo-owner",
      url: test.info().project.use.baseURL ?? "http://127.0.0.1:8796",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.goto(`/?project=${projectId}`);
  await expect(page.locator(".overview-item")).toHaveCount(
    SUMMARY_CARD_IDS.length,
  );
}
async function open(page: Page, card: SummaryCard, keyboard = false) {
  const button = page.getByRole("button", {
    name: `${labels[card]}の詳細を見る`,
    exact: true,
  });
  if (keyboard) await button.press("Enter");
  else await button.click();
  const dialog = page.getByRole("dialog", { name: labels[card], exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}
async function noOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(
    await page
      .getByRole("dialog")
      .evaluate((element) => element.scrollWidth <= element.clientWidth),
  ).toBe(true);
}

test("status cards include undated tasks and completing them updates the detail and overview counts", async ({
  page,
}) => {
  const id = await project();
  const todo = await create(id, { title: "期限なしの未着手" });
  const working = await create(id, {
    title: "期限なしの進行中",
    status: "in_progress",
  });
  await login(page, id);
  await expect(
    page.getByRole("button", { name: "チームの進捗の詳細を見る", exact: true }),
  ).toHaveCount(0);
  for (const [card, title, taskId] of [
    ["todo", "期限なしの未着手", todo],
    ["in_progress", "期限なしの進行中", working],
  ] as const) {
    await expect(page.locator(`.overview-${card} > strong`)).toHaveText("1");
    const dialog = await open(page, card);
    await expect(dialog.locator(".summary-detail-total")).toHaveText("1件");
    await dialog
      .getByRole("button", { name: `${title}を完了にする`, exact: true })
      .click();
    await expect(dialog.locator(".summary-detail-total")).toHaveText("0件");
    await expect(dialog.locator(".summary-detail-task")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(page.locator(`.overview-${card} > strong`)).toHaveText("0");
    const saved = await client().tasks.get({ id: taskId });
    expect(saved.task.status).toBe("done");
    const createdTask = created.find((task) => task.id === taskId);
    if (createdTask) createdTask.version = saved.task.version;
  }
  await expect(page.locator(".overview-completed > strong")).toHaveText("2");
  await expect(page.locator(".overview-all > strong")).toHaveText("2");
});

test("closes summary details and task editors on backdrop clicks while preserving inside clicks", async ({
  page,
}) => {
  const id = await project();
  await create(id, { title: "枠外タップの動作確認" });
  await login(page, id);
  const home = await page
    .getByRole("button", { name: "ホーム", exact: true })
    .boundingBox();
  if (!home) throw new Error("Home button is not visible");
  for (const card of SUMMARY_CARD_IDS) {
    const dialog = await open(page, card);
    await dialog
      .getByRole("heading", { name: labels[card], exact: true })
      .click();
    await expect(dialog).toBeVisible();
    const bounds = await dialog.boundingBox();
    if (!bounds) throw new Error("Summary dialog is not visible");
    await page.mouse.click(bounds.x + 0.5, bounds.y + bounds.height / 2);
    await expect(dialog).toBeVisible();
    if (card === "all") {
      await page.screenshot({
        path: `${screenshots}/backdrop-before.png`,
        animations: "disabled",
      });
      await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 40);
      await page.mouse.down();
      await page.mouse.move(4, 4);
      await page.mouse.up();
      await expect(dialog).toBeVisible();
      await page.mouse.move(4, 4);
      await page.mouse.down();
      await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 40);
      await page.mouse.up();
      await expect(dialog).toBeVisible();
    }
    await page.mouse.click(home.x + home.width / 2, home.y + home.height / 2);
    await expect(dialog).toHaveCount(0);
    expect(new URL(page.url()).searchParams.get("project")).toBe(id);
  }
  await page.screenshot({
    path: `${screenshots}/backdrop-after.png`,
    animations: "disabled",
  });
  const summary = await open(page, "all");
  await summary
    .getByRole("button", {
      name: "枠外タップの動作確認の詳細を開く",
      exact: true,
    })
    .click();
  const editor = page.getByRole("dialog", {
    name: "タスクの詳細",
    exact: true,
  });
  await expect(editor).toBeVisible();
  await editor.getByLabel("タスク名", { exact: true }).fill("入力中のタスク名");
  await editor.getByLabel("タスク名", { exact: true }).click();
  await expect(editor).toBeVisible();
  await expect(editor.getByLabel("タスク名", { exact: true })).toHaveValue(
    "入力中のタスク名",
  );
  await page.mouse.click(4, 4);
  // The typed title is unsaved, so the backdrop asks instead of dropping it.
  await page
    .getByRole("dialog", { name: "未保存の変更", exact: true })
    .getByRole("button", { name: "保存せずに閉じる", exact: true })
    .click();
  await expect(editor).toHaveCount(0);
  const keyboard = await open(page, "all", true);
  await page.keyboard.press("Escape");
  await expect(keyboard).toHaveCount(0);
});

test("dismisses summary details with a touch outside the modal on phones", async ({
  browser,
}) => {
  const id = await project();
  await create(id, { title: "スマホでタップを確認" });
  const context = await browser.newContext({
    hasTouch: true,
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  try {
    await login(page, id);
    const dialog = await open(page, "all");
    const bounds = await dialog.boundingBox();
    if (!bounds) throw new Error("Summary dialog is not visible");
    await page.touchscreen.tap(bounds.x + bounds.width / 2, bounds.y + 40);
    await expect(dialog).toBeVisible();
    await page.touchscreen.tap(4, 4);
    await expect(dialog).toHaveCount(0);
    await page.screenshot({
      path: `${screenshots}/backdrop-mobile-after.png`,
      animations: "disabled",
    });
  } finally {
    await context.close();
  }
});

test("refreshes open deadline details as time passes and the Japan date changes", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-10-10T14:59:20Z") });
  const id = await project();
  await create(id, { title: "本日中の提出", dueDate: "2026-10-10" });
  await create(id, { title: "明日の確認", dueDate: "2026-10-11" });
  await create(id, { title: "時刻指定の提出", dueAt: "2026-10-10T14:59:30Z" });
  await login(page, id);
  const overdue = await open(page, "overdue");
  await expect(overdue.locator(".summary-detail-total")).toHaveText("0件");
  await page.clock.runFor(30000);
  await expect(overdue.locator(".summary-detail-total")).toHaveText("1件");
  await expect(
    overdue.locator(".summary-detail-task-content > strong"),
  ).toHaveText("時刻指定の提出");
  await page.clock.runFor(30000);
  await expect(overdue.locator(".summary-detail-total")).toHaveText("2件");
  await expect(overdue.locator(".summary-detail-task")).toHaveCount(2);
  await page.keyboard.press("Escape");
  const today = await open(page, "today");
  await expect(today.locator(".summary-detail-total")).toHaveText("1件");
  await expect(
    today.locator(".summary-detail-task-content > strong"),
  ).toHaveText("明日の確認");
});

test("opens each summary category, shows status lists and retention copy on desktop and phones", async ({
  page,
}) => {
  await page.clock.install({ time: new Date("2026-10-10T05:00:00Z") });
  const id = await project();
  const fixtures: (Partial<TaskFields> & { title: string })[] = [
    {
      title: "取材の準備をまとめる",
      dueDate: "2026-10-10",
      status: "in_progress",
    },
    {
      title: "バナー案をチームに共有する",
      dueDate: "2026-10-11",
      assigneeId: null,
    },
    { title: "イラストの色を調整する", dueDate: "2026-10-13" },
    { title: "来週のミーティングを準備する", dueDate: "2026-10-14" },
    { title: "確認待ちの原稿を仕上げる", dueDate: "2026-10-09" },
    { title: "本日午前のレビューを確認する", dueAt: "2026-10-10T03:00:00Z" },
    {
      title: "公開済みページのチェック",
      dueDate: "2026-10-09",
      status: "done",
    },
    {
      title:
        "チームで新しいアイデアを集めて次の企画に向けた提案内容をゆっくり整理する",
      status: "done",
      dueDate: "2026-10-12",
    },
  ];
  for (const task of fixtures) await create(id, task);
  await login(page, id);
  const expected: Record<SummaryCard, string[]> = {
    all: fixtures.map((task) => task.title),
    today: [fixtures[0].title, fixtures[5].title],
    upcoming: [fixtures[1].title, fixtures[2].title],
    overdue: [fixtures[4].title, fixtures[5].title],
    completed: [fixtures[6].title, fixtures[7].title],
    progress: fixtures.map((task) => task.title),
    todo: fixtures
      .filter((task) => !task.status || task.status === "todo")
      .map((task) => task.title),
    in_progress: fixtures
      .filter((task) => task.status === "in_progress")
      .map((task) => task.title),
  };
  for (const card of SUMMARY_CARD_IDS) {
    const dialog = await open(page, card, card === "all");
    await expect(dialog.locator(".summary-detail-total")).toHaveText(
      `${expected[card].length}件`,
    );
    await expect(dialog.locator(".summary-detail-task")).toHaveCount(
      expected[card].length,
    );
    expect(
      (
        await dialog
          .locator(".summary-detail-task-content > strong")
          .allTextContents()
      ).sort(),
    ).toEqual([...expected[card]].sort());
    if (card === "all" || card === "completed")
      await expect(dialog.locator(".summary-detail-heading")).toContainText(
        "完了したタスクの保存期間は1年間です",
      );
    if (card === "todo" || card === "in_progress")
      await page.screenshot({
        path: `${screenshots}/${card}-desktop.png`,
        animations: "disabled",
      });
    await dialog.getByRole("button", { name: "閉じる", exact: true }).click();
  }
  const completed = await open(page, "completed");
  await completed
    .getByRole("button", {
      name: `${fixtures[6].title}の詳細を開く`,
      exact: true,
    })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(page.getByLabel("タスク名", { exact: true })).toHaveValue(
    fixtures[6].title,
  );
  await page.getByRole("button", { name: "閉じる", exact: true }).click();
  await page.getByRole("button", { name: "過去のタスク", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "過去のタスク", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "タスク保存期間は完了から1年間です。1年を過ぎたタスクは、古い順にチーム全員の共有データから削除されます。",
      { exact: true },
    ),
  ).toBeVisible();
  for (const width of [768, 390, 360]) {
    await page.setViewportSize({ width, height: 900 });
    const dialog = await open(page, "all");
    await noOverflow(page);
    await expect(dialog.locator(".summary-detail-task")).toHaveCount(8);
    if (width === 390)
      await page.screenshot({
        path: `${screenshots}/all-mobile.png`,
        fullPage: false,
        animations: "disabled",
      });
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  }
  await page.setViewportSize({ width: 1440, height: 1000 });
  await openSettings(page, "theme");
  await page.getByLabel("表示テーマ", { exact: true }).selectOption("dark");
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.getByRole("button", { name: "閉じる", exact: true }).click();
  await open(page, "today");
  await noOverflow(page);
  await page.screenshot({
    path: `${screenshots}/today-dark.png`,
    fullPage: true,
    animations: "disabled",
  });
});

test("pages hidden completed tasks and retries later pages without losing loaded rows", async ({
  page,
}) => {
  const id = await project();
  for (let index = 0; index < 57; index++)
    await create(id, {
      title: `保存済みの仕事 ${String(index + 1).padStart(2, "0")}`,
      status: "done",
    });
  await saveLayout({
    ...DEFAULT_LAYOUT,
    summaryCards: [...SUMMARY_CARD_IDS],
    completedTaskVisibility: "immediate",
  });
  await login(page, id);
  await expect(page.locator(".task-row")).toHaveCount(0);
  let failNext = true;
  await page.route("**/api/rpc/tasks/summaryDetails", (route) => {
    const body = route.request().postData() ?? "";
    if (failNext && body.includes('"cursor"'))
      return route.fulfill({
        status: 503,
        contentType: "application/json",
        body: '{"message":"Local test failure"}',
      });
    return route.continue();
  });
  const dialog = await open(page, "completed");
  await expect(dialog.locator(".summary-detail-total")).toHaveText("57件");
  await expect(dialog.locator(".summary-detail-task")).toHaveCount(50);
  await dialog
    .getByRole("button", { name: "さらに50件を表示", exact: true })
    .scrollIntoViewIfNeeded();
  await expect(dialog.getByRole("alert")).toContainText(
    "続きのタスクを読み込めませんでした",
  );
  await expect(dialog.locator(".summary-detail-task")).toHaveCount(50);
  failNext = false;
  await dialog
    .getByRole("button", { name: "続きを再読み込み", exact: true })
    .click();
  await expect(dialog.locator(".summary-detail-task")).toHaveCount(57);
  expect(
    new Set(
      await dialog
        .locator(".summary-detail-task .summary-detail-open")
        .evaluateAll((rows) =>
          rows.map((row) => row.getAttribute("aria-label")),
        ),
    ).size,
  ).toBe(57);
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(
    dialog.getByText("すべて表示しました（57件）", { exact: true }),
  ).toBeVisible();
});

test("handles empty results, initial failures and offline detail access", async ({
  page,
}) => {
  const id = await project();
  await login(page, id);
  await page.route("**/api/rpc/tasks/summaryDetails", (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: '{"message":"Local test failure"}',
    }),
  );
  const dialog = await open(page, "all");
  await expect(dialog.getByRole("alert")).toContainText(
    "タスクを読み込めませんでした",
  );
  await page.unroute("**/api/rpc/tasks/summaryDetails");
  await dialog.getByRole("button", { name: "再読み込み", exact: true }).click();
  await expect(dialog.locator(".summary-detail-total")).toHaveText("0件");
  await expect(
    dialog.getByText("該当するタスクはありません。", { exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  for (const card of ["todo", "in_progress"] as const) {
    const status = await open(page, card);
    await expect(status.locator(".summary-detail-total")).toHaveText("0件");
    await expect(
      status.getByText("該当するタスクはありません。", { exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
  }
  await page.context().setOffline(true);
  try {
    const offline = await open(page, "all");
    await expect(
      offline.getByText("カードの詳細はオンラインで確認できます。", {
        exact: true,
      }),
    ).toBeVisible();
    await expect(offline.locator(".summary-detail-task")).toHaveCount(0);
  } finally {
    await page.context().setOffline(false);
  }
});

test("keeps project and personal scopes and updates an open detail list after task changes", async ({
  page,
}) => {
  const id = await project();
  const otherId = await project();
  await create(id, { title: "自分が担当する制作" });
  await create(id, { title: "チームの確認待ち", assigneeId: null });
  await create(otherId, { title: "別プロジェクトのタスク" });
  await login(page, id);
  const dialog = await open(page, "all");
  await expect(dialog.locator(".summary-detail-task")).toHaveCount(2);
  await expect(
    dialog.getByRole("button", {
      name: "別プロジェクトのタスクの詳細を開く",
      exact: true,
    }),
  ).toHaveCount(0);
  await create(id, { title: "あとから届いたタスク" });
  await expect(dialog.locator(".summary-detail-task")).toHaveCount(3);
  await expect(dialog.locator(".summary-detail-total")).toHaveText("3件");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /^自分のタスク/ }).click();
  const mine = await open(page, "all");
  await expect(mine.locator(".summary-detail-scope")).toContainText(
    "自分の担当",
  );
  await expect(
    mine.getByRole("button", {
      name: "チームの確認待ちの詳細を開く",
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(
    mine.getByRole("button", {
      name: "自分が担当する制作の詳細を開く",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    mine.getByRole("button", {
      name: "別プロジェクトのタスクの詳細を開く",
      exact: true,
    }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "ホーム", exact: true }).click();
  const all = await open(page, "all");
  await expect(
    all.getByRole("button", {
      name: "チームの確認待ちの詳細を開く",
      exact: true,
    }),
  ).toBeVisible();
});
