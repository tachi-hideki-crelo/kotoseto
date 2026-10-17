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
async function project(name: string) {
  const { id } = await client().projects.create({
    workspaceId: "workspace-main",
    name,
    color: "#725bd4",
    operationId: crypto.randomUUID(),
  });
  const invite = await client().invitations.create({
    projectId: id,
    email: "member@example.test",
    operationId: crypto.randomUUID(),
  });
  await client("demo-member").invitations.accept({
    token: new URL(invite.url).hash.slice(8),
    operationId: crypto.randomUUID(),
  });
  return id;
}
const post = (
  projectId: string,
  body: string,
  rootMessageId?: string,
  user = "demo-owner",
) =>
  client(user).messages.create({
    projectId,
    body,
    rootMessageId,
    operationId: crypto.randomUUID(),
  });
async function login(page: Page, id: string, user = "demo-owner") {
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: user,
      url: test.info().project.use.baseURL ?? "http://127.0.0.1:8788",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.goto(`/?project=${id}&tab=chat`);
  await expect(
    page.getByRole("button", { name: "メッセージを送る", exact: true }),
  ).toBeVisible();
}
const distanceToEnd = (page: Page, selector = ".chat-main .chat-messages") =>
  page
    .locator(selector)
    .evaluate(
      (element) =>
        element.scrollHeight - element.scrollTop - element.clientHeight,
    );

test("an open source preview follows edits and deletion even outside the latest snapshot", async ({
  page,
}) => {
  const id = await project("元のチャットの同期"),
    fileId = crypto.randomUUID();
  const original = "変換済みタスクに保持する説明";
  const uploaded = await fetch(
    `${test.info().project.use.baseURL}/api/files/${id}`,
    {
      method: "POST",
      headers: {
        Cookie: "taskroom_dev=demo-owner",
        "Content-Type": "application/pdf",
        "X-Upload-Id": fileId,
        "X-File-Name": "source-preview.pdf",
      },
      body: "%PDF-1.7\nsynthetic source preview",
    },
  );
  expect(uploaded.ok).toBe(true);
  const root = await client().messages.create({
    projectId: id,
    body: original,
    attachmentIds: [fileId],
    operationId: crypto.randomUUID(),
  });
  const task = await client().tasks.create({
    projectId: id,
    title: "削除後も保持する変換済みタスク",
    description: original,
    sourceMessageId: root.id,
    operationId: crypto.randomUUID(),
  });
  for (let offset = 0; offset < 205; offset += 20)
    await Promise.all(
      Array.from({ length: Math.min(20, 205 - offset) }, (_, index) =>
        post(id, `新しい投稿 ${offset + index}`),
      ),
    );
  expect(
    (await client("demo-member").snapshot()).messages.some(
      (message) => message.id === root.id,
    ),
  ).toBe(false);
  await login(page, id, "demo-member");
  await page.goto(`/?project=${id}&task=${task.id}`);
  await page
    .getByRole("button", { name: "元のチャットを開く", exact: true })
    .click();
  const source = page.getByRole("dialog", {
    name: "元のチャット",
    exact: true,
  });
  await expect(source.locator(".message-body")).toHaveText(original);
  await expect(
    source.getByRole("link", { name: /source-preview.pdf/ }),
  ).toHaveCount(1);
  const updated = "別の端末で編集した元投稿";
  await client().messages.edit({
    id: root.id,
    version: 1,
    body: updated,
    operationId: crypto.randomUUID(),
  });
  await expect(source.locator(".message-body")).toHaveText(updated);
  await client().messages.delete({
    id: root.id,
    version: 2,
    operationId: crypto.randomUUID(),
  });
  await expect(source.getByRole("alert")).toBeVisible();
  await expect(source.locator(".message-body")).toHaveCount(0);
  await expect(
    source.getByRole("link", { name: /source-preview.pdf/ }),
  ).toHaveCount(0);
  await source.getByRole("button", { name: "閉じる", exact: true }).click();
  const detail = page.getByRole("dialog", {
    name: "タスクの詳細",
    exact: true,
  });
  await expect(detail.getByLabel("説明", { exact: true })).toHaveValue(
    original,
  );
  await expect(
    detail.getByRole("link", { name: /source-preview.pdf/ }),
  ).toHaveCount(1);
  expect(
    (await client("demo-member").tasks.get({ id: task.id })).attachments,
  ).toContainEqual(expect.objectContaining({ id: fileId }));
});

test("opens the newest page at its end, keeps older reading positions, and opens threads at the latest reply", async ({
  page,
}) => {
  const id = await project("最新表示の確認");
  let first = "",
    latest = "";
  for (let i = 0; i < 56; i++) {
    const { id: messageId } = await post(
      id,
      `会話 ${i}：チャット履歴を確認します。\n複数行でも最新の会話を最初に表示します。`,
    );
    if (!i) first = messageId;
    latest = messageId;
  }
  await login(page, id);
  await expect(page.locator(`#message-${latest}`)).toBeInViewport();
  await expect.poll(() => distanceToEnd(page)).toBeLessThan(3);
  const log = page.locator(".chat-main .chat-messages");
  await log.evaluate((element) => {
    element.scrollTop = 0;
  });
  const anchor = page.locator(".chat-main .chat-message").first();
  const anchorId = await anchor.getAttribute("id");
  const before = await anchor.evaluate(
    (element) => element.getBoundingClientRect().top,
  );
  await page
    .getByRole("button", { name: "以前のメッセージを表示", exact: true })
    .click();
  await expect(page.locator(`#message-${first}`)).toHaveCount(1);
  await expect
    .poll(async () =>
      Math.abs(
        (await page
          .locator(`#${anchorId}`)
          .evaluate((element) => element.getBoundingClientRect().top)) - before,
      ),
    )
    .toBeLessThan(3);
  const topBeforeIncoming = await log.evaluate((element) => element.scrollTop);
  await post(
    id,
    "過去ログを読んでいる間に届いた投稿",
    undefined,
    "demo-member",
  );
  await expect(page.locator(".chat-main .chat-message")).toHaveCount(57);
  expect(
    Math.abs(
      (await log.evaluate((element) => element.scrollTop)) - topBeforeIncoming,
    ),
  ).toBeLessThan(3);
  await openChatComposer(page);
  await page
    .getByLabel("メッセージ", { exact: true })
    .fill("自分の投稿後は最新へ移動");
  await page.getByRole("button", { name: "送信", exact: true }).click();
  await expect(page.locator(".chat-main .chat-message").last()).toContainText(
    "自分の投稿後は最新へ移動",
  );
  await expect.poll(() => distanceToEnd(page)).toBeLessThan(3);
  let lastReply = "";
  for (let i = 0; i < 25; i++)
    lastReply = (
      await post(
        id,
        `長いスレッドの返信 ${i}\n最新の返信から確認します。`,
        latest,
        "demo-member",
      )
    ).id;
  await page
    .locator(`#message-${latest}`)
    .getByRole("button", { name: "25件の返信", exact: true })
    .click();
  await expect(page.locator(`#thread-message-${lastReply}`)).toBeInViewport();
  await expect
    .poll(() => distanceToEnd(page, ".chat-thread-messages"))
    .toBeLessThan(3);
  await page.screenshot({
    path: "output/chat-refresh/desktop-latest-thread.png",
    animations: "disabled",
  });
});

test("starts a new search at its newest result without resetting the reader during synchronization", async ({
  page,
}) => {
  const id = await project("検索結果の表示位置"),
    messages = [];
  for (let index = 0; index < 55; index++)
    messages.push(await post(id, `検索位置 ${index}\n表示順序を確認します。`));
  await login(page, id);
  const log = page.locator(".chat-main .chat-messages");
  await expect.poll(() => distanceToEnd(page)).toBeLessThan(3);
  await page
    .getByRole("button", { name: "チャットを検索", exact: true })
    .click();
  await page
    .getByLabel("チャットの本文を検索", { exact: true })
    .fill("検索位置");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await expect(page.locator(".chat-search-summary")).toContainText("結果 50件");
  await expect(log.locator(".chat-message").first()).toContainText(
    "検索位置 54",
  );
  await expect
    .poll(() => log.evaluate((element) => element.scrollTop))
    .toBeLessThan(3);
  await log.evaluate((element) => {
    element.scrollTop = 400;
  });
  await expect
    .poll(() => log.evaluate((element) => element.scrollTop))
    .toBe(400);
  const changed = messages[25];
  await client().messages.edit({
    id: changed.id,
    body: "検索位置 25：同期による更新",
    version: 1,
    operationId: crypto.randomUUID(),
  });
  await expect(log.locator(`#message-${changed.id}`)).toContainText(
    "同期による更新",
  );
  expect(await log.evaluate((element) => element.scrollTop)).toBe(400);
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await expect
    .poll(() => log.evaluate((element) => element.scrollTop))
    .toBeLessThan(3);
});

test("keeps a visible thread root in place when earlier replies are inserted after it", async ({
  page,
}) => {
  const id = await project("親投稿の位置保持"),
    root = await post(id, "読み返している親投稿\n位置を保ちます。");
  for (let index = 0; index < 55; index++)
    await post(
      id,
      `親投稿より後に並ぶ返信 ${index}\n過去の返信です。`,
      root.id,
    );
  await login(page, id);
  await page
    .locator(`#message-${root.id}`)
    .getByRole("button", { name: "55件の返信", exact: true })
    .click();
  const log = page.locator(".chat-thread-messages"),
    anchor = log.locator(`#thread-message-${root.id}`);
  await expect(log.locator(".chat-message")).toHaveCount(51);
  await log.evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect(anchor).toBeInViewport();
  const top = await anchor.evaluate(
    (element) => element.getBoundingClientRect().top,
  );
  await log
    .getByRole("button", { name: "以前の返信を表示", exact: true })
    .click();
  await expect(log.locator(".chat-message")).toHaveCount(56);
  await expect(anchor).toBeInViewport();
  await expect
    .poll(async () =>
      Math.abs(
        (await anchor.evaluate(
          (element) => element.getBoundingClientRect().top,
        )) - top,
      ),
    )
    .toBeLessThan(3);
});

for (const inThread of [false, true])
  test(`keeps scrolling performed during delayed ${inThread ? "thread" : "channel"} pagination`, async ({
    page,
  }) => {
    const id = await project("読み込み待ちのスクロール"),
      root = await post(id, "スクロール位置の親投稿");
    await Promise.all(
      Array.from({ length: 55 }, (_, index) =>
        post(
          id,
          `履歴 ${index}\n待ち時間にも読み進めます。\n表示中の位置を保持します。`,
          inThread ? root.id : undefined,
        ),
      ),
    );
    await login(page, id);
    if (inThread)
      await page
        .locator(`#message-${root.id}`)
        .getByRole("button", { name: "55件の返信", exact: true })
        .click();
    const log = page.locator(
      inThread ? ".chat-thread-messages" : ".chat-main .chat-messages",
    );
    await expect(log.locator(".chat-message")).toHaveCount(inThread ? 51 : 50);
    let release!: () => void, started!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const requested = new Promise<void>((resolve) => {
      started = resolve;
    });
    let held = false;
    const routePattern = `**/api/rpc/threads/${inThread ? "get" : "list"}`;
    await page.route(routePattern, async (route) => {
      if (held || !route.request().postDataJSON()?.json?.before)
        return route.continue();
      held = true;
      const response = await route.fetch();
      started();
      await pending;
      await route.fulfill({ response });
    });
    await log
      .getByRole("button", {
        name: inThread ? "以前の返信を表示" : "以前のメッセージを表示",
        exact: true,
      })
      .click();
    await requested;
    const anchorId = await log
      .locator(".chat-message")
      .nth(5)
      .getAttribute("id");
    const anchor = page.locator(`#${anchorId}`);
    let before: number;
    try {
      await log.evaluate(
        (element) =>
          new Promise<void>((resolve) => {
            element.addEventListener(
              "scroll",
              () => requestAnimationFrame(() => resolve()),
              { once: true },
            );
            element.scrollTop = 400;
          }),
      );
      await expect(anchor).toBeInViewport();
      before = await anchor.evaluate(
        (element) => element.getBoundingClientRect().top,
      );
    } finally {
      release();
    }
    await expect(log.locator(".chat-message")).toHaveCount(56);
    await expect
      .poll(async () =>
        Math.abs(
          (await anchor.evaluate(
            (element) => element.getBoundingClientRect().top,
          )) - before,
        ),
      )
      .toBeLessThan(3);
    await page.unroute(routePattern);
  });

test("switches projects from the title and keeps history spacious on desktop and phones", async ({
  page,
}) => {
  const a = await project("会話A"),
    b = await project("会話B");
  await post(a, "Aの会話");
  await post(b, "Bの会話");
  await login(page, a);
  await expect(page.locator(".overview-strip")).toHaveCount(0);
  await expect(page.locator(".page-heading")).toHaveCount(0);
  await expect(
    page.locator(".chat-workspace > .chat-project-picker"),
  ).toHaveCount(0);
  await expect(page.getByLabel("メッセージ", { exact: true })).toHaveCount(0);
  const title = page.getByRole("button", {
    name: "プロジェクトを選択：会話A",
    exact: true,
  });
  await expect(title).toHaveText("会話A");
  await expect(title.locator("svg")).toHaveCount(1);
  await title.click();
  const picker = page.getByRole("region", {
    name: "プロジェクトのチャット",
    exact: true,
  });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(picker.locator('[aria-current="page"]')).toContainText("会話A");
  await picker.getByRole("button", { name: /^会話Bのチャット/ }).click();
  await expect(picker).toHaveCount(0);
  await expect(page.locator(".chat-channel-title h2")).toHaveText("会話B");
  await expect(page.locator(".chat-message")).toContainText("Bの会話");
  await expect(page).toHaveURL(new RegExp(`project=${b}.*tab=chat`));
  await expect(
    page.getByLabel("チャットの本文を検索", { exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole("button", { name: "メンバー 2人を確認", exact: true })
    .click();
  const members = page.getByRole("dialog", {
    name: "プロジェクトのメンバー",
    exact: true,
  });
  await expect(members.locator(".chat-member-row")).toHaveCount(2);
  await members.getByRole("button", { name: "閉じる", exact: true }).click();
  await page
    .getByRole("button", { name: "チャットを検索", exact: true })
    .click();
  await page
    .getByLabel("チャットの本文を検索", { exact: true })
    .fill("Bの会話");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await expect(page.locator(".chat-search-summary")).toContainText("結果 1件");
  await page.getByRole("button", { name: "会話に戻る", exact: true }).click();
  await page
    .getByRole("button", { name: "チャットを検索", exact: true })
    .click();
  for (const width of [1440, 768, 390, 360]) {
    await page.setViewportSize({ width, height: 900 });
    const switcher = page.getByRole("button", {
      name: "プロジェクトを選択：会話B",
      exact: true,
    });
    await expect(switcher).toBeInViewport();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    const trigger = page.getByRole("button", {
      name: "メッセージを送る",
      exact: true,
    });
    await expect(trigger).toBeInViewport();
    expect((await trigger.boundingBox())?.height).toBeLessThan(56);
    expect(
      await page
        .locator(".chat-messages")
        .evaluate(
          (element) =>
            element.clientHeight / (element.parentElement?.clientHeight ?? 1),
        ),
    ).toBeGreaterThan(0.7);
    if (width === 1440 || width === 390)
      await page.screenshot({
        path: `output/chat-refresh/${width}-chat-layout.png`,
        animations: "disabled",
      });
    await switcher.click();
    await expect(picker.locator('[aria-current="page"]')).toBeInViewport();
    await expect(picker.locator('[aria-current="page"]')).toBeFocused();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const menuBounds = await page
        .locator(".chat-project-dropdown")
        .boundingBox(),
      titleBounds = await switcher.boundingBox();
    expect(menuBounds?.y).toBeGreaterThanOrEqual(
      (titleBounds?.y ?? 0) + (titleBounds?.height ?? 0),
    );
    expect((menuBounds?.x ?? 0) + (menuBounds?.width ?? 0)).toBeLessThanOrEqual(
      width,
    );
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    if (width === 1440 || width === 390)
      await page.screenshot({
        path: `output/chat-refresh/${width}-project-dropdown.png`,
        animations: "disabled",
      });
    await page.keyboard.press("Home");
    await expect(picker.getByRole("button").first()).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(switcher).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(picker.getByRole("button").last()).toBeFocused();
    await page.keyboard.press("End");
    await expect(picker.getByRole("button").last()).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(switcher).toBeFocused();
    await switcher.press("ArrowDown");
    await expect(picker.locator('[aria-current="page"]')).toBeFocused();
    await picker.getByRole("button").last().focus();
    await page.keyboard.press("Tab");
    await expect(picker).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "チャットを検索", exact: true }),
    ).toBeFocused();
    await openChatComposer(page);
    const sheet = page.locator(".chat-composer-sheet");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const bounds = await sheet.boundingBox(),
      history = await page.locator(".chat-messages").boundingBox();
    expect(history?.height).toBeGreaterThan(200);
    expect((history?.y ?? 0) + (history?.height ?? 0)).toBeLessThanOrEqual(
      bounds?.y ?? 0,
    );
    await expect(
      sheet.getByRole("button", { name: "送信", exact: true }),
    ).toBeInViewport();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    if (width === 1440 || width === 390)
      await page.screenshot({
        path: `output/chat-refresh/${width}-composer-sheet.png`,
        animations: "disabled",
      });
    await closeChatComposer(page);
  }
});

test("project dropdown supports touch, long names and outside dismissal", async ({
  browser,
}) => {
  const aName = "スマホのプロジェクト選択A",
    bName = "スマホでも長い名前のプロジェクトをプルダウンから選択できます";
  const a = await project(aName),
    b = await project(bName);
  await post(a, "一覧の外にある履歴をタップできます");
  await post(b, "プルダウンで切り替えた会話");
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  try {
    const page = await context.newPage();
    await login(page, a);
    const trigger = page.getByRole("button", {
      name: `プロジェクトを選択：${aName}`,
      exact: true,
    });
    const picker = page.getByRole("region", {
      name: "プロジェクトのチャット",
      exact: true,
    });
    await trigger.tap();
    await expect(picker).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const history = await page
      .locator(".chat-main .chat-messages")
      .boundingBox();
    if (!history) throw new Error("Chat history is not visible");
    await page.touchscreen.tap(
      history.x + history.width / 2,
      history.y + history.height - 12,
    );
    await expect(picker).toHaveCount(0);
    await trigger.tap();
    await picker.getByRole("button", { name: `${bName}のチャット` }).tap();
    await expect(picker).toHaveCount(0);
    await expect(page.locator(".chat-channel-title h2")).toHaveText(bName);
    await expect(page.locator(".chat-main .message-body")).toHaveText(
      "プルダウンで切り替えた会話",
    );
    await expect(page).toHaveURL(new RegExp(`project=${b}.*tab=chat`));
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  } finally {
    await context.close();
  }
});

test("keeps history usable while composing, preserves drafts on close and keeps failed sends retryable", async ({
  page,
}) => {
  const id = await project("入力ウィンドウの確認");
  for (let index = 0; index < 18; index++)
    await post(
      id,
      `履歴を読むための投稿 ${index}\n入力中でも過去の会話を確認できます。`,
    );
  await login(page, id);
  await expect(page.locator(".composer")).toHaveCount(0);
  const input = await openChatComposer(page);
  await expect(input).toBeFocused();
  await input.fill("閉じても保持するメッセージ");
  await input.press("Escape");
  await expect(input).toHaveCount(0);
  const trigger = page.getByRole("button", { name: /メッセージを送る/ });
  await expect(trigger).toContainText("下書きあり");
  await expect(trigger).toBeFocused();
  await openChatComposer(page);
  await expect(input).toHaveValue("閉じても保持するメッセージ");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const history = page.getByRole("log", { name: "プロジェクトのメッセージ" });
  await expect
    .poll(() => history.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  await history.hover();
  await page.mouse.wheel(0, -10000);
  await expect
    .poll(() => history.evaluate((element) => element.scrollTop))
    .toBe(0);
  const oldPost = history.getByText("履歴を読むための投稿 0", { exact: false });
  await oldPost.click();
  await expect(oldPost).toBeInViewport();
  await expect(input).toHaveCount(0);
  await openChatComposer(page);
  await expect(input).toHaveValue("閉じても保持するメッセージ");
  await input.press("End");
  await input.pressSequentially("、履歴を読んでから追記");
  await expect(input).toHaveValue(
    "閉じても保持するメッセージ、履歴を読んでから追記",
  );
  await closeChatComposer(page);
  await openChatComposer(page);
  await expect(input).toHaveValue(
    "閉じても保持するメッセージ、履歴を読んでから追記",
  );
  await input.fill("@");
  await expect(
    page.getByRole("listbox", { name: "メンションの候補" }),
  ).toBeVisible();
  await input.press("Escape");
  await expect(
    page.getByRole("listbox", { name: "メンションの候補" }),
  ).toHaveCount(0);
  await expect(input).toBeVisible();
  await input.fill("失敗しても消さずに再送できるメッセージ");
  await page.route("**/api/rpc/messages/create", (route) =>
    route.abort("failed"),
  );
  await page.getByRole("button", { name: "送信", exact: true }).click();
  await expect(
    page.locator(".chat-composer-sheet").getByRole("alert"),
  ).toBeVisible();
  await expect(input).toHaveValue("失敗しても消さずに再送できるメッセージ");
  await page.unroute("**/api/rpc/messages/create");
  await page.getByRole("button", { name: "送信", exact: true }).click();
  await expect(input).toHaveCount(0);
  await expect(page.locator(".chat-message").last()).toContainText(
    "失敗しても消さずに再送できるメッセージ",
  );
  await expect(trigger).not.toContainText("下書きあり");
  await openChatComposer(page);
  await expect(input).toHaveValue("");
});

for (const touch of [false, true]) {
  test(`outside ${touch ? "touches" : "clicks"} close composers, preserve drafts and respect sending`, async ({
    browser,
  }) => {
    const id = await project(`枠外で閉じる確認 ${touch ? "スマホ" : "PC"}`);
    const root = await post(id, "履歴をタップして入力欄を閉じます");
    const context = await browser.newContext({
      viewport: { width: touch ? 390 : 1440, height: 900 },
      isMobile: touch,
      hasTouch: touch,
    });
    const page = await context.newPage();
    try {
      await login(page, id);
      const input = await openChatComposer(page);
      await input.fill("枠外で閉じても残る下書き");
      if (touch) await input.tap();
      else await input.click();
      await expect(input).toBeVisible();
      await page.locator('.composer input[type="file"]').setInputFiles({
        name: "draft-note.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.from("%PDF-1.7\nDisposable outside-tap test"),
      });
      await expect(page.locator(".composer .file-chip")).toHaveCount(1);
      const history = page.locator(`#message-${root.id} .message-body`);
      if (touch) await history.tap();
      else await history.click();
      await expect(input).toHaveCount(0);
      await openChatComposer(page);
      await expect(input).toHaveValue("枠外で閉じても残る下書き");
      await expect(page.locator(".composer .file-chip")).toHaveCount(1);

      await page
        .getByRole("button", { name: "チャットを検索", exact: true })
        .click();
      await expect(input).toHaveCount(0);
      await openChatComposer(page);
      const search = page.getByLabel("チャットの本文を検索", { exact: true });
      if (touch) await search.tap();
      else await search.click();
      await expect(input).toHaveCount(0);
      await expect(search).toBeFocused();
      await page
        .getByRole("button", { name: "チャットを検索", exact: true })
        .click();
      await openChatComposer(page);

      let release!: () => void, started!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      const sending = new Promise<void>((resolve) => {
        started = resolve;
      });
      await page.route("**/api/rpc/messages/create", async (route) => {
        started();
        await pending;
        await route.abort("failed");
      });
      try {
        await page.getByRole("button", { name: "送信", exact: true }).click();
        await sending;
        await expect(input).toBeDisabled();
        if (touch) await history.tap();
        else await history.click();
        await expect(input).toBeVisible();
        await expect(
          page
            .locator(".chat-composer-sheet")
            .getByRole("button", { name: "閉じる", exact: true }),
        ).toBeDisabled();
      } finally {
        release();
      }
      await expect(
        page.locator(".chat-composer-sheet").getByRole("alert"),
      ).toBeVisible();
      await page.unroute("**/api/rpc/messages/create");
      if (touch) await history.tap();
      else await history.click();
      await expect(input).toHaveCount(0);
      await page
        .locator(`#message-${root.id}`)
        .getByRole("button", { name: "スレッドで返信", exact: true })
        .click();
      const reply = await openChatComposer(page, true);
      await reply.fill("スレッドの下書きも保持します");
      const heading = page.getByRole("heading", {
        name: "スレッド",
        exact: true,
      });
      if (touch) await heading.tap();
      else await heading.click();
      await expect(reply).toHaveCount(0);
      await openChatComposer(page, true);
      await expect(reply).toHaveValue("スレッドの下書きも保持します");
    } finally {
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await context.close();
    }
  });
}

test("deletion confirms first, preserves other replies, syncs to another browser and reports failures", async ({
  page,
  browser,
}) => {
  const id = await project("削除の画面確認"),
    root = await post(id, "削除する投稿");
  const reply = await post(id, "別の人の返信は残す", root.id, "demo-member");
  await login(page, id);
  const peerContext = await browser.newContext();
  try {
    const peer = await peerContext.newPage();
    await login(peer, id, "demo-member");
    const row = page.locator(`#message-${root.id}`);
    await expect(
      peer
        .locator(`#message-${root.id}`)
        .getByRole("button", { name: "メッセージを削除", exact: true }),
    ).toHaveCount(0);
    await peer
      .getByRole("button", { name: "チャットを検索", exact: true })
      .click();
    await peer
      .getByLabel("チャットの本文を検索", { exact: true })
      .fill("削除する投稿");
    await peer.getByRole("button", { name: "検索", exact: true }).click();
    await expect(peer.locator(".chat-search-summary")).toContainText(
      "結果 1件",
    );
    await row
      .getByRole("button", { name: "メッセージを削除", exact: true })
      .click();
    let dialog = page.getByRole("dialog", {
      name: "メッセージを削除",
      exact: true,
    });
    await dialog
      .getByRole("button", { name: "キャンセル", exact: true })
      .click();
    await expect(row).toContainText("削除する投稿");
    await row
      .getByRole("button", { name: "メッセージを削除", exact: true })
      .click();
    await page.route("**/api/rpc/messages/delete", (route) =>
      route.abort("failed"),
    );
    dialog = page.getByRole("dialog", {
      name: "メッセージを削除",
      exact: true,
    });
    await dialog.getByRole("button", { name: "削除する", exact: true }).click();
    await expect(dialog).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "削除する", exact: true }),
    ).toBeEnabled();
    await expect(dialog.getByRole("alert")).toBeVisible();
    await expect(dialog.getByRole("alert")).not.toBeEmpty();
    await expect(row).toContainText("削除する投稿");
    await page.unroute("**/api/rpc/messages/delete");
    await dialog.getByRole("button", { name: "削除する", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(peer.locator(".chat-search-summary")).toContainText(
      "結果 0件",
    );
    await peer.getByRole("button", { name: "会話に戻る", exact: true }).click();
    for (const target of [page, peer]) {
      await expect(target.locator(`#message-${root.id}`)).toContainText(
        "このメッセージは削除されました。",
      );
      await expect(
        target
          .locator(`#message-${root.id}`)
          .getByRole("button", { name: "メッセージを編集", exact: true }),
      ).toHaveCount(0);
      await target
        .locator(`#message-${root.id}`)
        .getByRole("button", { name: "1件の返信", exact: true })
        .click();
      await expect(target.locator(`#thread-message-${reply.id}`)).toContainText(
        "別の人の返信は残す",
      );
      for (const name of ["メッセージを編集", "メッセージを削除"])
        await expect(
          target
            .locator(`#thread-message-${reply.id}`)
            .getByRole("button", { name, exact: true }),
        ).toHaveCount(target === peer ? 1 : 0);
    }
    await peer
      .locator(`#thread-message-${reply.id}`)
      .getByRole("button", { name: "メッセージを削除", exact: true })
      .click();
    await peer
      .getByRole("dialog", { name: "メッセージを削除", exact: true })
      .getByRole("button", { name: "削除する", exact: true })
      .click();
    await expect(page.locator(`#thread-message-${reply.id}`)).toContainText(
      "このメッセージは削除されました。",
    );
    await page.screenshot({
      path: "output/chat-refresh/deleted-thread.png",
      animations: "disabled",
    });
  } finally {
    await peerContext.close();
  }
});
