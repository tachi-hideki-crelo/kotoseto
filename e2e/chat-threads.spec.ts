import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { expect, type Page, test } from "@playwright/test";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import { closeChatComposer, openChatComposer } from "./chat-helper";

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
let projectId: string, rootId: string;
async function login(page: Page) {
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: "demo-owner",
      url: test.info().project.use.baseURL ?? "http://127.0.0.1:8788",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.goto(`/?project=${projectId}&tab=chat`);
  await expect(page.locator(`#message-${rootId}`)).toBeVisible();
}
async function reply(body: string, mentions: string[] = []) {
  return client("demo-member").messages.create({
    projectId,
    rootMessageId: rootId,
    body,
    mentions,
    attachmentIds: [],
    operationId: crypto.randomUUID(),
  });
}
const panel = (page: Page) =>
  page.getByRole("complementary", { name: "スレッド", exact: true });
async function open(page: Page) {
  await page
    .locator(`#message-${rootId}`)
    .getByRole("button", { name: /スレッドで返信|件の返信/ })
    .click();
  await expect(
    panel(page).getByRole("button", { name: /返信を送る/ }),
  ).toBeVisible();
}
test.beforeEach(async () => {
  projectId = (
    await client().projects.create({
      workspaceId: "workspace-main",
      name: "スレッドの画面確認",
      color: "#725bd4",
      operationId: crypto.randomUUID(),
    })
  ).id;
  const invite = await client().invitations.create({
    projectId,
    email: "member@example.test",
    operationId: crypto.randomUUID(),
  });
  await client("demo-member").invitations.accept({
    token: new URL(invite.url).hash.slice("#invite=".length),
    operationId: crypto.randomUUID(),
  });
  rootId = (
    await client().messages.create({
      projectId,
      body: "デザインの相談をしましょう",
      operationId: crypto.randomUUID(),
    })
  ).id;
});

test("replies belong to a parent, update live and remain separate from the project feed", async ({
  page,
}) => {
  await login(page);
  await open(page);
  const text = "スレッドにまとめた返信です";
  await openChatComposer(page, true);
  await panel(page).getByLabel("スレッドへの返信", { exact: true }).fill(text);
  await panel(page).getByRole("button", { name: "返信", exact: true }).click();
  await expect(
    panel(page).locator(".message-body").filter({ hasText: text }),
  ).toHaveCount(1);
  await expect(page.locator(".chat-main .chat-message")).toHaveCount(1);
  await expect(
    page
      .locator(`#message-${rootId}`)
      .getByRole("button", { name: "1件の返信", exact: true }),
  ).toBeVisible();
  const other = await reply("別のメンバーからの返答です");
  await expect(
    panel(page).locator(`#thread-message-${other.id}`),
  ).toBeVisible();
  await expect(
    page
      .locator(`#message-${rootId}`)
      .getByRole("button", { name: "2件の返信", exact: true }),
  ).toBeVisible();
  await panel(page)
    .getByRole("button", { name: "スレッドを閉じる", exact: true })
    .click();
  await expect(panel(page)).toHaveCount(0);
  await page.reload();
  await open(page);
  await expect(panel(page).locator(".chat-message")).toHaveCount(3);
});

test("a reply can be edited and converted to a task with its content and attachment", async ({
  page,
}) => {
  await login(page);
  await open(page);
  const body = "添付付きの返信をタスクにします";
  await openChatComposer(page, true);
  await panel(page).getByLabel("スレッドへの返信", { exact: true }).fill(body);
  await panel(page)
    .locator('input[type="file"]')
    .setInputFiles({
      name: "thread-note.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.7\nLocal thread attachment verification"),
    });
  await expect(panel(page).locator(".file-chip")).toHaveCount(1);
  await panel(page).getByRole("button", { name: "返信", exact: true }).click();
  const row = panel(page).locator(".chat-message").filter({ hasText: body });
  await expect(
    row.getByRole("link", { name: /thread-note.pdf/ }),
  ).toBeVisible();
  await row
    .getByRole("button", { name: "メッセージを編集", exact: true })
    .click();
  await page
    .getByLabel("メッセージの内容", { exact: true })
    .fill(`${body}（更新済み）`);
  await page.getByRole("button", { name: "変更を保存", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(row).toContainText("更新済み");
  await row.getByRole("button", { name: "タスクにする", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("textarea")).toHaveValue(`${body}（更新済み）`);
  await expect(dialog).toContainText("thread-note.pdf");
  await dialog
    .getByLabel("タスク名", { exact: true })
    .fill("スレッドから生まれたタスク");
  await dialog
    .getByRole("button", { name: "タスクを作成", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    row.getByRole("button", { name: "タスクを開く", exact: true }),
  ).toBeVisible();
  const task = (await client().snapshot()).tasks.find(
    (t) => t.title === "スレッドから生まれたタスク",
  );
  expect(task?.sourceMessageId).toBeTruthy();
});

test("reply unread badges keep the existing project-wide read-on-open behavior", async ({
  page,
}) => {
  await login(page);
  await page.getByRole("button", { name: "タスクビュー", exact: true }).click();
  await reply("別メンバーの未読の返信");
  const chat = page.getByRole("button", {
    name: "チャット（未読1件）",
    exact: true,
  });
  await expect(chat).toBeVisible();
  await chat.click();
  await expect
    .poll(
      async () => (await client().snapshot()).chatStates?.[projectId]?.unread,
    )
    .toBe(0);
  await expect(page.locator(".chat-main .chat-message")).toHaveCount(1);
  await expect(panel(page)).toHaveCount(0);
});

test("a failed thread feed keeps unread replies until a successful retry", async ({
  page,
}) => {
  await reply("読み込みに成功するまで未読を保持する返信");
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: "demo-owner",
      url: test.info().project.use.baseURL ?? "http://127.0.0.1:8788",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.route("**/api/rpc/threads/list", (route) => route.abort("failed"));
  await page.goto(`/?project=${projectId}&tab=chat`);
  await expect(
    page.getByText("最新のメッセージを読み込めませんでした。", {
      exact: false,
    }),
  ).toBeVisible();
  expect((await client().snapshot()).chatStates?.[projectId]?.unread).toBe(1);
  await page.unroute("**/api/rpc/threads/list");
  await page.getByRole("button", { name: "再読み込み", exact: true }).click();
  await expect(page.locator(`#message-${rootId}`)).toBeVisible();
  await expect
    .poll(
      async () => (await client().snapshot()).chatStates?.[projectId]?.unread,
    )
    .toBe(0);
});

test("search and notification targets open the entire thread even for a reply", async ({
  page,
}) => {
  const posted = await reply("通知と検索から開くスレッド返信", ["demo-owner"]);
  await login(page);
  await page
    .getByRole("button", { name: "チャットを検索", exact: true })
    .click();
  await page
    .getByLabel("チャットの本文を検索", { exact: true })
    .fill("検索から開く");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  const found = page.locator(`#message-${posted.id}`);
  await expect(found).toContainText("スレッド内の返信");
  await found
    .getByRole("button", { name: "スレッドを開く", exact: true })
    .click();
  await expect(panel(page)).toContainText("デザインの相談をしましょう");
  await expect(panel(page)).toContainText("通知と検索から開くスレッド返信");
  await page.goto(`/?project=${projectId}&tab=chat&message=${posted.id}`);
  await expect(
    panel(page).locator(`#thread-message-${posted.id}`),
  ).toBeVisible();
});

test("a new snapshot during the first pending feed is fetched again before acknowledging unread", async ({
  page,
}) => {
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: "demo-owner",
      url: test.info().project.use.baseURL ?? "http://127.0.0.1:8788",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  let release!: () => void, captured!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const initial = new Promise<void>((resolve) => {
    captured = resolve;
  });
  let first = true;
  await page.route("**/api/rpc/threads/list", async (route) => {
    if (!first) return route.continue();
    first = false;
    const response = await route.fetch();
    captured();
    await gate;
    await route.fulfill({ response });
  });
  try {
    await page.goto(`/?project=${projectId}&tab=chat`);
    await initial;
    await expect(page.getByText("同期済み", { exact: true })).toBeVisible();
    const advanced = page.waitForResponse(async (response) => {
      if (!response.url().endsWith("/api/rpc/snapshot")) return false;
      const data = await response.json();
      return data.json?.chatStates?.[projectId]?.unread === 1;
    });
    await reply("初回読み込み中に届いた返信");
    await advanced;
    release();
    await expect(
      page
        .locator(`#message-${rootId}`)
        .getByRole("button", { name: "1件の返信", exact: true }),
    ).toBeVisible();
    await expect
      .poll(
        async () => (await client().snapshot()).chatStates?.[projectId]?.unread,
      )
      .toBe(0);
  } finally {
    release();
  }
});

test("a failed response retains the reply and retry reuses the same operation without duplicates", async ({
  page,
}) => {
  await login(page);
  await open(page);
  const body = "通信が不安定でも二重投稿しない返信";
  await openChatComposer(page, true);
  await panel(page).getByLabel("スレッドへの返信", { exact: true }).fill(body);
  let intercepted = 0;
  await page.route("**/api/rpc/messages/create", async (route) => {
    intercepted++;
    if (intercepted === 1) {
      await route.fetch();
      await route.abort("failed");
    } else await route.continue();
  });
  await panel(page).getByRole("button", { name: "返信", exact: true }).click();
  await expect(panel(page).getByRole("alert")).toBeVisible();
  await expect(
    panel(page).getByLabel("スレッドへの返信", { exact: true }),
  ).toHaveValue(body);
  await closeChatComposer(page);
  await panel(page)
    .getByRole("button", { name: "スレッドを閉じる", exact: true })
    .click();
  await open(page);
  await openChatComposer(page, true);
  await panel(page).getByRole("button", { name: "返信", exact: true }).click();
  await expect(
    panel(page).getByLabel("スレッドへの返信", { exact: true }),
  ).toHaveCount(0);
  expect(
    (
      await client().threads.get({ projectId, messageId: rootId })
    ).messages.filter((m) => m.body === body),
  ).toHaveLength(1);
});

test("older parent posts and replies load without mixing the two lists", async ({
  page,
}) => {
  await login(page);
  await Promise.all(
    Array.from({ length: 55 }, (_, i) =>
      client().messages.create({
        projectId,
        body: `ページ分割する投稿 ${i + 1}`,
        operationId: crypto.randomUUID(),
      }),
    ),
  );
  const oldReply = await reply("古い返信の検索対象");
  await Promise.all(
    Array.from({ length: 54 }, (_, i) => reply(`ページ分割する返信 ${i + 1}`)),
  );
  await page.reload();
  await expect(page.locator(".chat-main .chat-message")).toHaveCount(50);
  await page
    .getByRole("button", { name: "以前のメッセージを表示", exact: true })
    .click();
  await expect(page.locator(".chat-main .chat-message")).toHaveCount(56);
  await open(page);
  await expect(panel(page).locator(".chat-message")).toHaveCount(51);
  let releaseOlder!: () => void, olderStarted!: () => void;
  const pendingOlder = new Promise<void>((resolve) => {
    releaseOlder = resolve;
  });
  const olderRequested = new Promise<void>((resolve) => {
    olderStarted = resolve;
  });
  let held = false;
  await page.route("**/api/rpc/threads/get", async (route) => {
    if (held || !route.request().postDataJSON()?.json?.before)
      return route.continue();
    held = true;
    const response = await route.fetch();
    olderStarted();
    await pendingOlder;
    await route.fulfill({ response });
  });
  await panel(page)
    .getByRole("button", { name: "以前の返信を表示", exact: true })
    .click();
  await olderRequested;
  try {
    const refreshed = page.waitForResponse(async (response) => {
      if (!response.url().endsWith("/api/rpc/snapshot") || !response.ok())
        return false;
      const payload = await response.json();
      return payload.json.messages.some(
        (message: { id: string; body: string }) =>
          message.id === rootId &&
          message.body === "履歴の読み込み中に同期した親投稿",
      );
    });
    await client().messages.edit({
      id: rootId,
      version: 1,
      body: "履歴の読み込み中に同期した親投稿",
      operationId: crypto.randomUUID(),
    });
    await refreshed;
  } finally {
    releaseOlder();
  }
  await expect(panel(page).locator(".chat-message")).toHaveCount(56);
  await expect(panel(page).locator(`#thread-message-${rootId}`)).toContainText(
    "履歴の読み込み中に同期した親投稿",
  );
  await page.unroute("**/api/rpc/threads/get");
  await expect(page.locator(".chat-main .chat-message")).toHaveCount(56);
  await expect(
    panel(page).getByRole("button", { name: "以前の返信を表示", exact: true }),
  ).toHaveCount(0);
  // Start with a fresh query cache: search and deep links must locate old replies.
  await page.goto(`/?project=${projectId}&tab=chat&message=${oldReply.id}`);
  await expect(
    panel(page).locator(`#thread-message-${oldReply.id}`),
  ).toBeInViewport();
  await panel(page)
    .getByRole("button", { name: "スレッドを閉じる", exact: true })
    .click();
  await page
    .getByRole("button", { name: "チャットを検索", exact: true })
    .click();
  await page
    .getByLabel("チャットの本文を検索", { exact: true })
    .fill("古い返信の検索対象");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await page
    .locator(`#message-${oldReply.id}`)
    .getByRole("button", { name: "スレッドを開く", exact: true })
    .click();
  await expect(
    panel(page).locator(`#thread-message-${oldReply.id}`),
  ).toBeInViewport();
});

test("main-feed pagination catches up an edit while the thread stays open", async ({
  page,
}) => {
  await login(page);
  await open(page);
  const posts = await Promise.all(
    Array.from({ length: 55 }, (_, index) =>
      client().messages.create({
        projectId,
        body: `別スレッド表示中の投稿 ${index}`,
        operationId: crypto.randomUUID(),
      }),
    ),
  );
  await expect(page.locator(".chat-main .chat-message")).toHaveCount(50);
  let release!: () => void, started!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const requested = new Promise<void>((resolve) => {
    started = resolve;
  });
  let held = false;
  await page.route("**/api/rpc/threads/list", async (route) => {
    if (held || !route.request().postDataJSON()?.json?.before)
      return route.continue();
    held = true;
    const response = await route.fetch();
    started();
    await pending;
    await route.fulfill({ response });
  });
  await page
    .getByRole("button", { name: "以前のメッセージを表示", exact: true })
    .click();
  await requested;
  const changed = posts.at(-1);
  if (!changed) throw new Error("The fixture must include a recent post");
  const body = "スレッドを閉じずに同期する本文";
  try {
    const snapshot = page.waitForResponse(async (response) => {
      if (!response.url().endsWith("/api/rpc/snapshot") || !response.ok())
        return false;
      return (await response.json()).json.messages.some(
        (message: { id: string; body: string }) =>
          message.id === changed.id && message.body === body,
      );
    });
    const thread = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/rpc/threads/get") && response.ok(),
    );
    await client().messages.edit({
      id: changed.id,
      version: 1,
      body,
      operationId: crypto.randomUUID(),
    });
    await snapshot;
    await thread;
  } finally {
    release();
  }
  await expect(page.locator(".chat-main .chat-message")).toHaveCount(56);
  await expect(page.locator(`#message-${changed.id}`)).toContainText(body);
  await expect(panel(page)).toBeVisible();
  await page.unroute("**/api/rpc/threads/list");
});

test("phone threads preserve drafts when closed, fit light and dark layouts, and keep task actions", async ({
  page,
}) => {
  await reply(`https://example.com/${"long-path".repeat(25)}`);
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page);
  await open(page);
  await openChatComposer(page, true);
  await panel(page)
    .getByLabel("スレッドへの返信", { exact: true })
    .fill("閉じても保持する下書き");
  await expect(page.locator(".chat-main")).not.toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: "output/chat-threads/2026-10-16/mobile-light.png",
    fullPage: true,
  });
  await closeChatComposer(page);
  await panel(page)
    .getByRole("button", { name: "チャットに戻る", exact: true })
    .click();
  await expect(page.locator(".chat-main")).toBeVisible();
  await open(page);
  await openChatComposer(page, true);
  await expect(
    panel(page).getByLabel("スレッドへの返信", { exact: true }),
  ).toHaveValue("閉じても保持する下書き");
  await page.locator("html").evaluate((node) => node.classList.add("dark"));
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: "output/chat-threads/2026-10-16/mobile-dark.png",
    fullPage: true,
  });
  await expect(
    panel(page).getByRole("button", { name: "タスクにする", exact: true }),
  ).toHaveCount(2);
});
