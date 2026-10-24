import { readFile } from "node:fs/promises";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { expect, type Page, test } from "@playwright/test";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import {
  DEFAULT_LAYOUT,
  type Layout,
  viewSelections,
} from "../packages/shared/src/index";

function client(user = "demo-owner"): AppRouterClient {
  return createORPCClient(
    new RPCLink({
      url: `${test.info().project.use.baseURL}/api/rpc`,
      fetch: (request, init) => {
        const input = new Request(request, init);
        input.headers.set("Cookie", `taskroom_dev=${user}`);
        return fetch(input);
      },
    }),
  );
}
let original: Layout;
const prefix = () => `メモ検証 ${crypto.randomUUID().slice(0, 8)}`;
async function layout(value: Layout) {
  const snapshot = await client().snapshot();
  await client().layout.save({
    workspaceId: "workspace-main",
    version: snapshot.layoutVersion,
    layout: {
      ...value,
      views: value.views.map((view) => ({ ...view, ...viewSelections(view) })),
    },
    operationId: crypto.randomUUID(),
  });
}
async function login(page: Page, tab = "tasks", user = "demo-owner") {
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: user,
      url: test.info().project.use.baseURL ?? "http://127.0.0.1:8831",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.goto(`/?tab=${tab}`);
  await expect(
    page.getByRole("heading", { name: "ワークスペース", exact: true }),
  ).toBeVisible();
}
async function createMemo(
  page: Page,
  title: string,
  body = "個人のメモ\n次の行も保存",
) {
  await page.getByRole("button", { name: "メモを追加", exact: true }).click();
  await page.getByLabel("メモのタイトル", { exact: true }).fill(title);
  await page.getByLabel("メモの本文", { exact: true }).fill(body);
  await page.getByRole("button", { name: "メモを保存", exact: true }).click();
  await expect(page.getByLabel("メモのタイトル", { exact: true })).toBeHidden();
  await expect(page.getByText("メモを保存しました")).toBeVisible();
  const note = (await client().notes.list({ query: title })).notes[0];
  // 保存するとモーダルが閉じるので、続きの操作のために開き直す。
  await page.locator(".note-card").filter({ hasText: title }).click();
  await expect(page.getByText("保存済み", { exact: true })).toBeVisible();
  return note;
}
test.beforeEach(async () => {
  original = (await client().snapshot()).layout;
  await layout({
    ...DEFAULT_LAYOUT,
    views: [{ ...DEFAULT_LAYOUT.views[2], title: "検証ボード", width: 3 }],
  });
});
test.afterEach(async () => {
  await layout(original);
});

test("board columns follow status checkboxes and toolbar filtering immediately", async ({
  page,
}) => {
  await login(page);
  const board = page.getByRole("region", { name: "検証ボード", exact: true });
  await expect(board.locator(".board-column")).toHaveCount(3);
  await page
    .getByRole("button", { name: "検証ボードの表示設定", exact: true })
    .click();
  const status = page
    .getByRole("dialog")
    .getByRole("group", { name: "ステータス", exact: true });
  await status.getByLabel("未着手", { exact: true }).check();
  await status.getByLabel("進行中", { exact: true }).check();
  await page.getByRole("button", { name: "設定を保存", exact: true }).click();
  await expect(board.locator(".board-column")).toHaveCount(2);
  await expect(board.locator(".board-done")).toHaveCount(0);
  await page.reload();
  await expect(board.locator(".board-column")).toHaveCount(2);
  await page.getByRole("button", { name: "絞り込み", exact: true }).click();
  await page
    .locator(".filter-bar")
    .getByRole("button", { name: "未着手", exact: true })
    .click();
  await expect(board.locator(".board-column")).toHaveCount(1);
  await expect(board.locator(".board-todo")).toHaveCount(1);
});
test("keyboard dragging skips a hidden middle status and empty selected columns remain", async ({
  page,
}) => {
  const title = prefix();
  const task = await client().tasks.create({
    projectId: "project-web",
    title,
    operationId: crypto.randomUUID(),
  });
  await layout({
    ...DEFAULT_LAYOUT,
    views: [
      {
        ...DEFAULT_LAYOUT.views[2],
        title: "検証ボード",
        statuses: ["todo", "done"],
      },
    ],
  });
  await login(page);
  const board = page.getByRole("region", { name: "検証ボード", exact: true });
  await expect(board.locator(".board-in_progress")).toHaveCount(0);
  await expect(board.locator(".board-done")).toBeVisible();
  const handle = board.getByRole("button", {
    name: `${title}を移動`,
    exact: true,
  });
  await handle.scrollIntoViewIfNeeded();
  await handle.focus();
  await page.keyboard.press("Space");
  await expect(page.locator(".task-drag-preview")).toBeVisible();
  await expect(board.locator(".board-todo")).toHaveClass(/is-over/);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await page.keyboard.press("ArrowRight");
  await expect(board.locator(".board-done")).toHaveClass(/is-over/);
  await page.keyboard.press("Space");
  await expect(
    board.locator(".board-done .task-card").filter({ hasText: title }),
  ).toHaveCount(1);
  const saved = await client().tasks.get({ id: task.id });
  expect(saved.task.status).toBe("done");
  await client().tasks.delete({
    id: task.id,
    version: saved.task.version,
    operationId: crypto.randomUUID(),
  });
});
test("notes save, reload, edit, search and stay private across member accounts", async ({
  page,
  browser,
}) => {
  await login(page);
  await page.getByRole("button", { name: "メモ", exact: true }).click();
  await expect(page.getByText("このメモは自分だけが見られます")).toBeVisible();
  const title = prefix();
  const note = await createMemo(page, title);
  await page.getByRole("button", { name: "閉じる", exact: true }).click();
  await page.goto("/?project=project-web&tab=notes");
  await page.locator(".note-card").filter({ hasText: title }).click();
  await expect(page.getByLabel("メモの本文")).toHaveValue(
    "個人のメモ\n次の行も保存",
  );
  await page.getByLabel("メモの本文").fill(`編集後 ${title}\n新しい内容`);
  await page.getByRole("button", { name: "メモを保存", exact: true }).click();
  await expect(page.getByLabel("メモのタイトル", { exact: true })).toBeHidden();
  await page.getByLabel("メモを検索", { exact: true }).fill(`編集後 ${title}`);
  await page
    .locator(".notes-search")
    .getByRole("button", { name: "検索", exact: true })
    .click();
  await expect(page.locator(".note-card")).toHaveCount(1);
  const context = await browser.newContext();
  const other = await context.newPage();
  await login(other, "notes", "demo-member");
  await expect(
    other.locator(".note-card").filter({ hasText: title }),
  ).toHaveCount(0);
  await context.close();
  await client().notes.delete({
    id: note.id,
    version: 2,
    operationId: crypto.randomUUID(),
  });
});
test("note files retain text and HTML is safe when opened", async ({
  page,
}) => {
  await login(page, "notes");
  const title = prefix(),
    body = "日本語のメモ\n<script>alert('unsafe')</script>\n&本文";
  const note = await createMemo(page, title, body);
  for (const format of ["txt", "md", "html", "json"]) {
    await page.getByLabel("出力形式", { exact: true }).selectOption(format);
    const downloadPromise = page.waitForEvent("download");
    await page
      .getByRole("button", { name: "ダウンロード", exact: true })
      .click();
    const file = await downloadPromise;
    expect(file.suggestedFilename()).toBe(`${title}.${format}`);
    const path = await file.path();
    if (!path) throw new Error("Export is missing");
    const content = await readFile(path, "utf8");
    if (format === "json") expect(JSON.parse(content).body).toBe(body);
    else if (format === "html") {
      expect(content).toContain("&lt;script&gt;");
      expect(content).not.toContain("<script>");
    } else expect(content).toContain(body);
  }
  await client().notes.delete({
    id: note.id,
    version: 1,
    operationId: crypto.randomUUID(),
  });
});
test("note conversion chooses a project and retains the original note", async ({
  page,
}) => {
  await login(page, "notes");
  const title = prefix(),
    body = "タスクにしたい内容\n個人の原文も残す";
  const note = await createMemo(page, title, body);
  await page.getByRole("button", { name: "タスクに変換", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "メモからタスクを作成", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("タスク名", { exact: true })).toHaveValue(title);
  await expect(page.getByLabel("説明", { exact: true })).toHaveValue(body);
  await expect(
    page.getByText(/選択したプロジェクトのメンバーに共有/),
  ).toBeVisible();
  await page
    .getByRole("dialog", { name: "メモからタスクを作成", exact: true })
    .getByLabel("プロジェクト", { exact: true })
    .selectOption("project-web");
  await page.getByRole("button", { name: "タスクを作成", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "変換したタスクを開く", exact: true }),
  ).toBeVisible();
  expect((await client().notes.get({ id: note.id })).body).toBe(body);
  const linked = await client().notes.get({ id: note.id });
  if (!linked.taskId) throw new Error("Converted task is missing");
  expect(
    (await client("demo-member").tasks.get({ id: linked.taskId })).task.title,
  ).toBe(title);
  await expect(
    client("demo-member").notes.get({ id: note.id }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  await page
    .getByRole("button", { name: "変換したタスクを開く", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "タスクの詳細", exact: true }),
  ).toBeVisible();
  await client().notes.delete({
    id: note.id,
    version: linked.version,
    operationId: crypto.randomUUID(),
  });
  await client().tasks.delete({
    id: linked.taskId,
    version: 1,
    operationId: crypto.randomUUID(),
  });
});
test("conflicting edits retain input, and unsaved changes require a discard choice", async ({
  page,
}) => {
  await login(page, "notes");
  const title = prefix(),
    note = await createMemo(page, title);
  await client().notes.update({
    id: note.id,
    version: 1,
    title,
    body: "別の端末で保存",
    operationId: crypto.randomUUID(),
  });
  await page
    .getByLabel("メモの本文", { exact: true })
    .fill("保持する自分の入力");
  await page.getByRole("button", { name: "メモを保存", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("別の端末");
  await expect(page.getByLabel("メモの本文", { exact: true })).toHaveValue(
    "保持する自分の入力",
  );
  await page.mouse.click(10, 300);
  await expect(
    page.getByRole("dialog", { name: "未保存の変更", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "編集を続ける", exact: true }).click();
  await expect(page.getByLabel("メモの本文", { exact: true })).toHaveValue(
    "保持する自分の入力",
  );
  await page
    .getByRole("button", {
      name: "最新の内容を読み込む（入力を置き換える）",
      exact: true,
    })
    .click();
  await expect(page.getByLabel("メモの本文", { exact: true })).toHaveValue(
    "別の端末で保存",
  );
  await page.getByRole("button", { name: "削除", exact: true }).click();
  await page
    .getByRole("button", { name: "メモを削除する", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.locator(".note-card").filter({ hasText: title }),
  ).toHaveCount(0);
});
test("the memo tab and editor fit a phone-sized screen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "notes");
  await expect(
    page.getByRole("button", { name: "メモ", exact: true }),
  ).toBeInViewport();
  await page.getByRole("button", { name: "メモを追加", exact: true }).click();
  await expect(page.getByLabel("メモの本文", { exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(
    await page
      .getByRole("dialog")
      .evaluate((node) => node.scrollWidth <= node.clientWidth),
  ).toBe(true);
});
test("on a phone, the memo saves with one tap while the body is focused", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 600 });
  await login(page, "notes");
  const title = prefix();
  await page.getByRole("button", { name: "メモを追加", exact: true }).click();
  await page.getByLabel("メモのタイトル", { exact: true }).fill(title);
  const body = page.getByLabel("メモの本文", { exact: true });
  await body.fill("入力中のメモ\n".repeat(30));
  await body.focus();
  const save = page.getByRole("button", { name: "メモを保存", exact: true });
  await expect(save).toBeInViewport();
  const box = await save.boundingBox();
  if (!box) throw new Error("Save button is missing");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  // 押した瞬間にフォーカスが保存ボタンへ移らない（スマホでキーボードが閉じて画面が動かない）。
  // 並列のテストによる再描画でフォーカスが body に戻ることがあるため、ボタンでないことだけを見る。
  expect(
    await page.evaluate(() => document.activeElement?.tagName ?? ""),
  ).not.toBe("BUTTON");
  await page.mouse.up();
  await expect(page.getByLabel("メモのタイトル", { exact: true })).toBeHidden();
  const note = (await client().notes.list({ query: title })).notes[0];
  expect(note?.title).toBe(title);
  if (note)
    await client().notes.delete({
      id: note.id,
      version: 1,
      operationId: crypto.randomUUID(),
    });
});
test("the memo saves once even when Safari delivers the release before the press", async ({
  page,
}) => {
  // MacのSafariは日本語入力中にトラックパッドのタップで押すと、
  // pointerup が pointerdown より先に届き click が起きない（WebKit bug 219670）。
  await login(page, "notes");
  const title = prefix();
  await page.getByRole("button", { name: "メモを追加", exact: true }).click();
  await page.getByLabel("メモのタイトル", { exact: true }).fill(title);
  await page.getByLabel("メモの本文", { exact: true }).focus();
  const box = await page
    .getByRole("button", { name: "メモを保存", exact: true })
    .boundingBox();
  if (!box) throw new Error("Save button is missing");
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  for (const type of ["mouseReleased", "mousePressed"] as const)
    await cdp.send("Input.dispatchMouseEvent", {
      type,
      x,
      y,
      button: "left",
      clickCount: 1,
    });
  await expect(page.getByLabel("メモのタイトル", { exact: true })).toBeHidden();
  await cdp.send("Input.dispatchMouseEvent", {
    type: "mouseReleased",
    x,
    y,
    button: "left",
    clickCount: 1,
  });
  const notes = (await client().notes.list({ query: title })).notes;
  expect(notes).toHaveLength(1);
  for (const note of notes)
    await client().notes.delete({
      id: note.id,
      version: 1,
      operationId: crypto.randomUUID(),
    });
});
test("right clicks never save, and a keyboard retry after an empty title saves at once", async ({
  page,
}) => {
  await login(page, "notes");
  await page.getByRole("button", { name: "メモを追加", exact: true }).click();
  const save = page.getByRole("button", { name: "メモを保存", exact: true });
  const box = await save.boundingBox();
  if (!box) throw new Error("Save button is missing");
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  const cdp = await page.context().newCDPSession(page);
  const send = (
    type: "mousePressed" | "mouseReleased",
    button: "left" | "right",
  ) =>
    cdp.send("Input.dispatchMouseEvent", { type, x, y, button, clickCount: 1 });
  const title = page.getByLabel("メモのタイトル", { exact: true });
  await title.fill(prefix());
  await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
  for (let i = 0; i < 2; i++) {
    await send("mousePressed", "right");
    await send("mouseReleased", "right");
  }
  await expect(title).toBeVisible();
  // タイトルが空のまま逆順で押すと入力エラーになり、直したあとのキーボード操作は1回で保存できる。
  await title.fill("");
  await send("mouseReleased", "left");
  await send("mousePressed", "left");
  await expect(title).toBeVisible();
  const name = prefix();
  await title.fill(name);
  await save.focus();
  await page.keyboard.press("Enter");
  await expect(title).toBeHidden();
  const notes = (await client().notes.list({ query: name })).notes;
  expect(notes).toHaveLength(1);
  for (const note of notes)
    await client().notes.delete({
      id: note.id,
      version: 1,
      operationId: crypto.randomUUID(),
    });
});
