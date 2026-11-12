import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { expect, type Page, test } from "@playwright/test";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import {
  DEFAULT_LAYOUT,
  type Layout,
  tokyoDate,
} from "../packages/shared/src/index";
import { openSettings } from "./settings-helper";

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
const unique = (label: string) => `${label} ${crypto.randomUUID().slice(0, 8)}`;
let original: Layout, projectId: string;
async function saveLayout(layout: Layout) {
  const snapshot = await client().snapshot();
  await client().layout.save({
    workspaceId: "workspace-main",
    version: snapshot.layoutVersion,
    layout,
    operationId: crypto.randomUUID(),
  });
}
async function login(page: Page, query = `?project=${projectId}`) {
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
test.beforeEach(async () => {
  original = (await client().snapshot()).layout;
  projectId = (
    await client().projects.create({
      workspaceId: "workspace-main",
      name: unique("改善確認"),
      color: "#6686b0",
      operationId: crypto.randomUUID(),
    })
  ).id;
  await saveLayout({ ...DEFAULT_LAYOUT, theme: "light" });
});
test.afterEach(async () => {
  await saveLayout(original);
});

test("the completion check turns on at the tap, before the save returns", async ({
  page,
}) => {
  const title = unique("即時チェック");
  await client().tasks.create({
    title,
    description: "",
    status: "todo",
    priority: "none",
    assigneeId: null,
    dueDate: null,
    dueAt: null,
    attachmentIds: [],
    projectId,
    operationId: crypto.randomUUID(),
  });
  await login(page);
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/rpc/tasks/setStatus", async (route) => {
    await held;
    await route.continue();
  });
  const check = page.getByRole("button", {
    name: `${title}を完了にする`,
    exact: true,
  });
  await check.first().click();
  // The server has not answered yet; the box must already show the check.
  await expect(
    page.getByRole("button", { name: `${title}を未着手に戻す`, exact: true }),
  ).not.toHaveCount(0, { timeout: 1000 });
  release();
  await expect
    .poll(
      async () =>
        (await client().snapshot()).tasks.find((task) => task.title === title)
          ?.status,
    )
    .toBe("done");
});

test("the check returns to empty when the save fails", async ({ page }) => {
  const title = unique("失敗時に戻す");
  await client().tasks.create({
    title,
    description: "",
    status: "todo",
    priority: "none",
    assigneeId: null,
    dueDate: null,
    dueAt: null,
    attachmentIds: [],
    projectId,
    operationId: crypto.randomUUID(),
  });
  await login(page);
  await page.route("**/api/rpc/tasks/setStatus", (route) => route.abort());
  const failed = page.waitForEvent("requestfailed", (request) =>
    request.url().includes("/api/rpc/tasks/setStatus"),
  );
  await page
    .getByRole("button", { name: `${title}を完了にする`, exact: true })
    .first()
    .click();
  await failed;
  await expect(
    page.getByRole("button", { name: `${title}を完了にする`, exact: true }),
  ).not.toHaveCount(0);
  await expect(
    page.getByRole("button", { name: `${title}を未着手に戻す`, exact: true }),
  ).toHaveCount(0);
});

test("a click outside the memo editor saves the memo and closes it", async ({
  page,
}) => {
  const title = unique("枠外で保存");
  await login(page, "?tab=notes");
  await page.getByRole("button", { name: "メモを追加", exact: true }).click();
  await page.getByLabel("メモのタイトル", { exact: true }).fill(title);
  await page.getByLabel("メモの本文", { exact: true }).fill("本文");
  // The editor is a drawer on the right; click the backdrop just left of it,
  // at its vertical middle, whatever the viewport size.
  const drawer = await page
    .getByRole("dialog", { name: "新しいメモ", exact: true })
    .boundingBox();
  if (!drawer) throw new Error("Missing memo editor");
  await page.mouse.click(drawer.x / 2, drawer.y + drawer.height / 2);
  await expect(page.getByText("メモを保存しました")).toBeVisible();
  await expect(page.getByLabel("メモのタイトル", { exact: true })).toBeHidden();
  expect((await client().notes.list({ query: title })).notes).toHaveLength(1);
});

test("the unsaved memo dialog keeps its text and buttons off the border", async ({
  page,
}) => {
  await login(page, "?tab=notes");
  await page.getByRole("button", { name: "メモを追加", exact: true }).click();
  await page.getByLabel("メモの本文", { exact: true }).fill("閉じる前の入力");
  await page.getByRole("button", { name: "閉じる", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "未保存の変更" });
  await expect(dialog).toBeVisible();
  const box = await dialog.boundingBox();
  const text = await dialog
    .getByText("変更を保存せずにメモを閉じますか？")
    .boundingBox();
  const button = await dialog
    .getByRole("button", { name: "保存せずに閉じる", exact: true })
    .boundingBox();
  if (!box || !text || !button) throw new Error("Missing dialog layout");
  expect(text.x - box.x).toBeGreaterThanOrEqual(16);
  expect(
    box.y + box.height - (button.y + button.height),
  ).toBeGreaterThanOrEqual(16);
  await dialog
    .getByRole("button", { name: "保存せずに閉じる", exact: true })
    .click();
  await expect(page.getByLabel("メモの本文", { exact: true })).toBeHidden();
});

test("closing a new task with input asks first; an untouched one closes at once", async ({
  page,
}) => {
  await login(page);
  const add = page
    .getByRole("button", { name: "タスクを追加", exact: true })
    .first();
  await add.click();
  const form = page.getByRole("dialog", { name: "新しいタスク", exact: true });
  await expect(form).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(form).toBeHidden();
  await expect(page.getByRole("dialog", { name: "未保存の変更" })).toHaveCount(
    0,
  );

  await add.click();
  await page.getByLabel("タスク名", { exact: true }).fill("途中まで入力");
  await page.keyboard.press("Escape");
  const confirm = page.getByRole("dialog", { name: "未保存の変更" });
  await expect(confirm).toContainText(
    "入力した内容を保存せずにタスクの作成をやめますか？",
  );
  await confirm
    .getByRole("button", { name: "編集を続ける", exact: true })
    .click();
  await expect(page.getByLabel("タスク名", { exact: true })).toHaveValue(
    "途中まで入力",
  );
  await form.getByRole("button", { name: "閉じる", exact: true }).click();
  await confirm
    .getByRole("button", { name: "保存せずに閉じる", exact: true })
    .click();
  await expect(form).toBeHidden();
});

test("the create button stays at the bottom of the task form without scrolling", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 700 });
  await login(page);
  await page
    .getByRole("button", { name: "タスクを追加", exact: true })
    .first()
    .click();
  const create = page.getByRole("button", {
    name: "タスクを作成",
    exact: true,
  });
  await expect(create).toBeInViewport();
  const title = unique("下の作成ボタン");
  await page.getByLabel("タスク名", { exact: true }).fill(title);
  await create.click();
  await expect(
    page.getByRole("dialog", { name: "新しいタスク", exact: true }),
  ).toBeHidden();
  await expect
    .poll(async () =>
      (await client().snapshot()).tasks.some((task) => task.title === title),
    )
    .toBe(true);
});

test("the password can be shown and hidden on the login screen", async ({
  page,
  baseURL,
}) => {
  // Without the dev cookie the local server signs in as demo-owner.
  await page
    .context()
    .addCookies([
      { name: "taskroom_dev", value: "logged-out", url: baseURL as string },
    ]);
  await page.route("**/api/config", (route) =>
    route.fulfill({
      json: {
        local: true,
        googleReady: false,
        emailReady: true,
        turnstileSiteKey: null,
      },
    }),
  );
  await page.goto("/");
  const password = page.locator("#auth-password");
  await password.fill("test-only-password-42");
  await expect(password).toHaveAttribute("type", "password");
  const toggle = page.getByRole("button", {
    name: "パスワードを表示",
    exact: true,
  });
  await toggle.click();
  await expect(password).toHaveAttribute("type", "text");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await toggle.click();
  await expect(password).toHaveAttribute("type", "password");
});

test("a recurring task's content and lead days can be edited", async ({
  page,
}) => {
  const title = unique("編集前の定期");
  const [year, month] = tokyoDate().split("-").map(Number);
  // The first day of next month keeps the next addition in the future.
  const dueDate = new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 10);
  await client().tasks.create({
    title,
    description: "",
    status: "todo",
    priority: "none",
    assigneeId: null,
    dueDate,
    dueAt: null,
    attachmentIds: [],
    projectId,
    recurrence: { unit: "month", interval: 1, advanceDays: 1 },
    operationId: crypto.randomUUID(),
  });
  await login(page);
  const settings = await openSettings(page);
  await settings
    .getByRole("button", { name: "定期タスクの管理", exact: true })
    .click();
  const manager = page.getByRole("dialog", {
    name: "定期タスクの管理",
    exact: true,
  });
  await manager
    .getByLabel("プロジェクト", { exact: true })
    .selectOption(projectId);
  const item = manager.locator(".recurring-item").filter({ hasText: title });
  await item.getByRole("button", { name: "編集", exact: true }).click();
  const editor = page.getByRole("dialog", {
    name: "定期タスクを編集",
    exact: true,
  });
  const edited = unique("編集後の定期");
  await editor.getByLabel("タイトル", { exact: true }).fill(edited);
  // Closing with changes asks first; continuing keeps the input.
  await editor.getByRole("button", { name: "キャンセル", exact: true }).click();
  const discard = page.getByRole("dialog", { name: "未保存の変更" });
  await discard
    .getByRole("button", { name: "編集を続ける", exact: true })
    .click();
  await expect(editor.getByLabel("タイトル", { exact: true })).toHaveValue(
    edited,
  );
  await editor.getByLabel("説明", { exact: true }).fill("編集した説明");
  await editor.getByLabel("優先度", { exact: true }).selectOption("high");
  await editor
    .getByLabel("期限の何日前に追加するか", { exact: true })
    .fill("3");
  await editor.getByRole("button", { name: "保存する", exact: true }).click();
  await expect(editor).toBeHidden();
  const updated = manager
    .locator(".recurring-item")
    .filter({ hasText: edited });
  await expect(updated).toContainText("期限の3日前に追加");
  const record = (await client().recurringTasks.list({ projectId })).tasks[0];
  expect(record.template).toMatchObject({
    title: edited,
    description: "編集した説明",
    priority: "high",
    dueDate,
  });
  expect(record.rule.advanceDays).toBe(3);
});
