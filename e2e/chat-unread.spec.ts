import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { expect, type Page, test } from "@playwright/test";
import type { AppRouterClient } from "../packages/api/src/routers/index";

const screenshots = "output/chat-unread/2026-10-10";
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
async function project() {
  const owner = client();
  const { id } = await owner.projects.create({
    workspaceId: "workspace-main",
    name: "未読表示の確認",
    description: "相談やアイデアを、気軽に共有しましょう。",
    color: "#9580cf",
    operationId: crypto.randomUUID(),
  });
  const invite = await owner.invitations.create({
    projectId: id,
    email: "member@example.test",
    operationId: crypto.randomUUID(),
  });
  await client("demo-member").invitations.accept({
    token: new URL(invite.url).hash.slice("#invite=".length),
    operationId: crypto.randomUUID(),
  });
  return id;
}
async function post(
  projectId: string,
  user = "demo-member",
  body = "次のミーティングで相談しましょう！",
) {
  return client(user).messages.create({
    projectId,
    body,
    mentions: [],
    attachmentIds: [],
    operationId: crypto.randomUUID(),
  });
}
async function unread(projectId: string, user = "demo-owner") {
  return (await client(user).snapshot()).chatStates?.[projectId]?.unread;
}
async function login(page: Page, projectId: string, tab = "tasks") {
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: "demo-owner",
      url: test.info().project.use.baseURL ?? "http://127.0.0.1:8795",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.goto(`/?project=${projectId}&tab=${tab}`);
  await expect(page.locator(".content-tabs")).toBeVisible();
}
const chat = (page: Page) =>
  page.locator(".content-tabs").getByRole("button", { name: /^チャット/ });
const tasks = (page: Page) =>
  page
    .locator(".content-tabs")
    .getByRole("button", { name: "タスクビュー", exact: true });
const badge = (page: Page) => chat(page).locator(".count");
async function open(page: Page) {
  await chat(page).click();
  await expect(
    page.getByRole("button", { name: "メッセージを送る", exact: true }),
  ).toBeVisible();
  await expect(badge(page)).toHaveCount(0);
}

test("shows only unread incoming posts, clears on open and stays clear after reload", async ({
  page,
}) => {
  const id = await project();
  await post(id, "demo-owner", "デザイン案をまとめました。確認お願いします！");
  await post(id, "demo-member", "ありがとうございます。配色がいいですね！");
  await post(id, "demo-member", "次のミーティングで詳しく相談しましょう。");
  await login(page, id);
  await expect(badge(page)).toHaveText("2");
  await expect(chat(page)).toHaveAccessibleName("チャット（未読2件）");
  await page.screenshot({
    path: `${screenshots}/before-open.png`,
    fullPage: true,
    animations: "disabled",
  });
  await open(page);
  await expect.poll(() => unread(id)).toBe(0);
  expect(await unread(id, "demo-member")).toBe(1);
  await expect(page.locator(".chat-message")).toHaveCount(3);
  await page.screenshot({
    path: `${screenshots}/after-open.png`,
    fullPage: true,
    animations: "disabled",
  });
  await tasks(page).click();
  await expect(badge(page)).toHaveCount(0);
  await page.reload();
  await expect(chat(page)).toBeVisible();
  await expect(badge(page)).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(chat(page)).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await open(page);
  await page.screenshot({
    path: `${screenshots}/mobile-after-open.png`,
    fullPage: true,
    animations: "disabled",
  });
});

test("updates new arrivals in another browser, skips own posts and reads arrivals while chat is open", async ({
  page,
  browser,
}) => {
  const id = await project();
  await login(page, id);
  const peerContext = await browser.newContext();
  try {
    const peer = await peerContext.newPage();
    await login(peer, id);
    const incoming = await post(id);
    await expect(badge(page)).toHaveText("1");
    await expect(badge(peer)).toHaveText("1");
    await post(id, "demo-owner");
    await expect(badge(page)).toHaveText("1");
    await open(page);
    await expect.poll(() => unread(id)).toBe(0);
    await expect(badge(peer)).toHaveCount(0);
    await client("demo-member").messages.edit({
      id: incoming.id,
      version: 1,
      body: "相談内容を追記しました。",
      operationId: crypto.randomUUID(),
    });
    await expect(page.locator(`#message-${incoming.id}`)).toContainText(
      "相談内容を追記しました。",
    );
    expect(await unread(id)).toBe(0);
    const whileOpen = await post(
      id,
      "demo-member",
      "チャット表示中の新しい相談です。",
    );
    await expect(page.locator(`#message-${whileOpen.id}`)).toBeVisible();
    await expect.poll(() => unread(id)).toBe(0);
    await expect(badge(peer)).toHaveCount(0);
    await tasks(page).click();
    await post(id);
    await expect(badge(page)).toHaveText("1");
    await expect(badge(peer)).toHaveText("1");
  } finally {
    await peerContext.close();
  }
});

test("keeps unread counts separate by project and does not read on the history tab", async ({
  page,
}) => {
  const first = await project(),
    second = await project();
  await post(first);
  await post(second);
  await login(page, first, "history");
  await expect(page.locator(".completed-history")).toBeVisible();
  await expect(badge(page)).toHaveText("1");
  expect(await unread(first)).toBe(1);
  await open(page);
  await expect.poll(() => unread(first)).toBe(0);
  expect(await unread(second)).toBe(1);
  await page.goto(`/?project=${second}`);
  await expect(badge(page)).toHaveText("1");
});

test("retains unread state when saving fails and supports explicit retry", async ({
  page,
}) => {
  const id = await project();
  await post(id);
  await login(page, id);
  await page.route("**/api/rpc/messages/read", (route) =>
    route.abort("failed"),
  );
  await open(page);
  await expect(page.locator(".chat-main").getByRole("alert")).toContainText(
    "既読状態を保存できませんでした。",
  );
  expect(await unread(id)).toBe(1);
  await tasks(page).click();
  await expect(badge(page)).toHaveText("1");
  await open(page);
  await expect(page.locator(".chat-main").getByRole("alert")).toBeVisible();
  await page.unroute("**/api/rpc/messages/read");
  await page
    .locator(".chat-main")
    .getByRole("button", { name: "再試行", exact: true })
    .click();
  await expect.poll(() => unread(id)).toBe(0);
  await expect(page.locator(".chat-main").getByRole("alert")).toHaveCount(0);
  await tasks(page).click();
  await expect(badge(page)).toHaveCount(0);
});

test("does not mark background or offline views read and resumes when visible and online", async ({
  page,
}) => {
  const id = await project();
  await post(id);
  await page.addInitScript(() => {
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => true,
    });
  });
  let reads = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/api/rpc/messages/read")) reads++;
  });
  await login(page, id, "chat");
  await expect(page.locator(".chat-message")).toHaveCount(1);
  expect(await unread(id)).toBe(1);
  expect(reads).toBe(0);
  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", {
      configurable: true,
      get: () => false,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(() => unread(id)).toBe(0);
  await tasks(page).click();
  await post(id);
  await expect(badge(page)).toHaveText("1");
  const beforeOffline = reads;
  await page.context().setOffline(true);
  await expect(page.locator(".offline-banner")).toBeVisible();
  await open(page);
  expect(await unread(id)).toBe(1);
  expect(reads).toBe(beforeOffline);
  await page.context().setOffline(false);
  await expect.poll(() => unread(id)).toBe(0);
  await tasks(page).click();
  await expect(badge(page)).toHaveCount(0);
});

test("loads the selected project's recent posts before reading when other projects fill the snapshot", async ({
  page,
}) => {
  const id = await project(),
    other = await project();
  const target = await post(
    id,
    "demo-member",
    "表示上限に埋もれない大切な相談です。",
  );
  for (let start = 0; start < 205; start += 5)
    await Promise.all(
      Array.from({ length: Math.min(5, 205 - start) }, () => post(other)),
    );
  const snapshot = await client().snapshot();
  expect(snapshot.messages.some((m) => m.projectId === id)).toBe(false);
  await login(page, id);
  await expect(badge(page)).toHaveText("1");
  await page.route("**/api/rpc/messages/recent", (route) =>
    route.abort("failed"),
  );
  await open(page);
  await expect(page.locator(".chat-main").getByRole("alert")).toContainText(
    "最新のメッセージを読み込めませんでした。",
  );
  expect(await unread(id)).toBe(1);
  await page.unroute("**/api/rpc/messages/recent");
  await page
    .locator(".chat-main")
    .getByRole("button", { name: "再読み込み", exact: true })
    .click();
  await expect(page.locator(`#message-${target.id}`)).toBeVisible();
  await expect.poll(() => unread(id)).toBe(0);
  expect(await unread(other)).toBe(205);
});

test("keeps posts hidden by search unread until the normal conversation is shown", async ({
  page,
}) => {
  const id = await project();
  await post(id, "demo-member", "議事録を共有しました。");
  await login(page, id);
  await open(page);
  await expect.poll(() => unread(id)).toBe(0);
  await page
    .getByRole("button", { name: "チャットを検索", exact: true })
    .click();
  await page.getByLabel("チャットの本文を検索", { exact: true }).fill("議事録");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await expect(page.locator(".chat-search-summary")).toContainText("結果 1件");
  const incoming = await post(
    id,
    "demo-member",
    "来週のスケジュールについて相談です。",
  );
  await expect
    .poll(async () =>
      (await client().snapshot()).messages.some((m) => m.id === incoming.id),
    )
    .toBe(true);
  await tasks(page).click();
  await expect(badge(page)).toHaveText("1");
  expect(await unread(id)).toBe(1);
  await open(page);
  await expect(page.locator(`#message-${incoming.id}`)).toBeVisible();
  await expect.poll(() => unread(id)).toBe(0);
});
