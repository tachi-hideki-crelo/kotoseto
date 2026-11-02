import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import { openSettings } from "./settings-helper";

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
const post = (
  projectId: string,
  body: string,
  rootMessageId?: string,
  user = "demo-member",
) =>
  client(user).messages.create({
    projectId,
    body,
    rootMessageId,
    operationId: crypto.randomUUID(),
  });
const upload = async (project: string, user = "demo-member") => {
  const response = await fetch(
    `${test.info().project.use.baseURL}/api/files/${project}`,
    {
      method: "POST",
      headers: {
        Cookie: `taskroom_dev=${user}`,
        "Content-Type": "application/pdf",
        "X-File-Name": encodeURIComponent("hidden-notes.pdf"),
        "X-Upload-Id": crypto.randomUUID(),
      },
      body: Buffer.from("%PDF-1.7\nTest file"),
    },
  );
  if (!response.ok) throw new Error(`upload failed: ${response.status}`);
  return ((await response.json()) as { id: string }).id;
};
const block = () =>
  client().blocks.add({
    userId: "demo-member",
    operationId: crypto.randomUUID(),
  });
async function login(page: Page, url: string) {
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: "demo-owner",
      url: test.info().project.use.baseURL ?? "http://127.0.0.1:8788",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.goto(url);
}
const panel = (page: Page) =>
  page.getByRole("complementary", { name: "スレッド", exact: true });
const foldButton = (scope: ReturnType<Page["locator"]>) =>
  scope.getByRole("button", {
    name: "ブロック中のユーザーの投稿 表示する",
    exact: true,
  });
const MEMBER = "佐藤 美咲";
const SENT = "通報を受け付けました。できるだけ早く確認します。";
const trigger = (scope: ReturnType<Page["locator"]>) =>
  scope.getByRole("button", {
    name: "このメッセージの通報・ブロック",
    exact: true,
  });
const menu = (page: Page, name = MEMBER) =>
  page.getByRole("dialog", { name: `${name}について`, exact: true });
const reportDialog = (page: Page) =>
  page.getByRole("dialog", { name: "通報する", exact: true });
const blockDialog = (page: Page, name = MEMBER) =>
  page.getByRole("dialog", {
    name: `${name}をブロックしますか？`,
    exact: true,
  });
const teamSection = (list: Locator) =>
  list.locator(".friend-section").filter({
    has: list.page().getByRole("heading", { name: "チームのメンバー" }),
  });
const taskButton = (scope: ReturnType<Page["locator"]>) =>
  scope.getByRole("button", { name: "タスクにする", exact: true });
const ROOT_TEXT = "ブロックした人の最初の投稿です";
const REPLY_TEXT = "ブロックした人のスレッド返信です";

let projectId: string;
test.beforeEach(async () => {
  projectId = (
    await client().projects.create({
      workspaceId: "workspace-main",
      name: "通報とブロックの畳み表示",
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
});
const friendIds: string[] = [];
// Remember the friend this test added, to remove it afterwards.
const rememberFriend = async (
  match: (friend: { userId: string | null; email: string }) => boolean,
) => {
  const found = (await client().friends.list({})).friends.find(match);
  if (found) friendIds.push(found.id);
};
test.afterEach(async () => {
  for (const userId of ["demo-member", "demo-outsider"])
    await client().blocks.remove({
      userId,
      operationId: crypto.randomUUID(),
    });
  for (const id of friendIds.splice(0))
    await client()
      .friends.remove({ id, operationId: crypto.randomUUID() })
      .catch(() => undefined);
});

test("folds a blocked person's post, reply, and search result, and reveals it in place", async ({
  page,
}) => {
  const root = await post(projectId, ROOT_TEXT);
  const reply = await post(projectId, REPLY_TEXT, root.id);
  const mine = await post(
    projectId,
    "自分の投稿は畳まれません",
    undefined,
    "demo-owner",
  );
  await block();
  await login(page, `/?project=${projectId}&tab=chat`);
  const rootMessage = page.locator(`#message-${root.id}`);
  await expect(foldButton(rootMessage)).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(rootMessage.getByText(ROOT_TEXT)).toHaveCount(0);
  await expect(rootMessage.getByText("佐藤 美咲")).toBeVisible();
  await expect(
    rootMessage.getByRole("button", { name: "タスクにする", exact: true }),
  ).toHaveCount(0);
  await expect(page.locator(`#message-${mine.id}`)).toContainText(
    "自分の投稿は畳まれません",
  );
  await foldButton(rootMessage).click();
  await expect(rootMessage.getByText(ROOT_TEXT)).toBeVisible();
  await expect(
    rootMessage.getByRole("button", { name: /表示する|隠す/ }),
  ).toHaveAttribute("aria-expanded", "true");
  await expect(
    rootMessage.getByRole("button", { name: "タスクにする", exact: true }),
  ).toBeVisible();

  // The thread stays reachable and its replies fold too.
  await rootMessage
    .getByRole("button", { name: "1件の返信", exact: true })
    .click();
  const threadReply = panel(page).locator(`#thread-message-${reply.id}`);
  await expect(foldButton(threadReply)).toBeVisible();
  await expect(panel(page).getByText(REPLY_TEXT)).toHaveCount(0);
  // The thread's root is a blocked author's post too, so it folds as well.
  const threadRoot = panel(page).locator(`#thread-message-${root.id}`);
  await expect(foldButton(threadRoot)).toBeVisible();
  await expect(threadRoot.getByText(ROOT_TEXT)).toHaveCount(0);
  await foldButton(threadReply).click();
  await expect(panel(page).getByText(REPLY_TEXT)).toBeVisible();
  await panel(page)
    .getByRole("button", { name: "スレッドを閉じる", exact: true })
    .click();

  // A search result folds the same way.
  await page
    .getByRole("button", { name: "チャットを検索", exact: true })
    .click();
  await page
    .getByLabel("チャットの本文を検索", { exact: true })
    .fill("スレッド返信");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  const found = page.locator(`#message-${reply.id}`);
  await expect(foldButton(found)).toBeVisible();
  await expect(found.getByText(REPLY_TEXT)).toHaveCount(0);
  await found
    .getByRole("button", { name: "スレッドを開く", exact: true })
    .click();
  await expect(panel(page)).toBeVisible();
});

test("folds a blocked person's post in the source dialog", async ({ page }) => {
  const root = await post(projectId, ROOT_TEXT);
  const task = await client().tasks.create({
    projectId,
    title: "ブロックした人の投稿から作ったタスク",
    description: ROOT_TEXT,
    sourceMessageId: root.id,
    operationId: crypto.randomUUID(),
  });
  await block();
  await login(page, `/?project=${projectId}&task=${task.id}`);
  await page
    .getByRole("button", { name: "元のチャットを開く", exact: true })
    .click();
  const source = page.getByRole("dialog", {
    name: "元のチャット",
    exact: true,
  });
  await expect(foldButton(source)).toBeVisible();
  await expect(source.locator(".message-body")).toHaveCount(0);
  await foldButton(source).click();
  await expect(source.locator(".message-body")).toHaveText(ROOT_TEXT);
});

test("shows everything when the server sends no blockedUserIds", async ({
  page,
}) => {
  const root = await post(projectId, ROOT_TEXT);
  await block();
  let stripped = 0;
  await page.route("**/api/rpc/snapshot", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    if (Array.isArray(body.json?.blockedUserIds)) stripped++;
    delete body.json?.blockedUserIds;
    await route.fulfill({ response, json: body });
  });
  await login(page, `/?project=${projectId}&tab=chat`);
  const rootMessage = page.locator(`#message-${root.id}`);
  await expect(rootMessage.getByText(ROOT_TEXT)).toBeVisible();
  await expect(foldButton(rootMessage)).toHaveCount(0);
  expect(stripped).toBeGreaterThan(0);
});

test("reports a post and blocks the author by default", async ({ page }) => {
  const root = await post(projectId, "通報してブロックする投稿です");
  await login(page, `/?project=${projectId}&tab=chat`);
  const message = page.locator(`#message-${root.id}`);
  await trigger(message).click();
  await menu(page)
    .getByRole("button", { name: "通報する", exact: true })
    .click();
  const dialog = reportDialog(page);
  const reasons = dialog.getByRole("radio");
  await expect(reasons).toHaveCount(4);
  await expect(dialog.getByRole("radio", { name: "スパム" })).toBeVisible();
  await expect(
    dialog.getByRole("radio", { name: "嫌がらせ・いじめ" }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("radio", { name: "性的・暴力的など不適切な内容" }),
  ).toBeVisible();
  await expect(dialog.getByRole("radio", { name: "その他" })).toBeVisible();
  const note = dialog.getByLabel("詳しい内容（任意）");
  await expect(note).toHaveAttribute("maxlength", "1000");
  const blockBox = dialog.getByRole("checkbox", {
    name: "この人もブロックする",
  });
  await expect(blockBox).toBeChecked();
  const submit = dialog.getByRole("button", {
    name: "通報を送信",
    exact: true,
  });
  await expect(submit).toBeDisabled();
  await dialog.getByRole("radio", { name: "スパム" }).check();
  await note.fill("宣伝ばかり送ってきます");
  const sent = page.waitForRequest("**/api/rpc/reports/create");
  await submit.click();
  expect((await sent).postDataJSON().json).toMatchObject({
    targetUserId: "demo-member",
    messageId: root.id,
    reason: "spam",
    note: "宣伝ばかり送ってきます",
    block: true,
  });
  await expect(page.getByText(SENT)).toBeVisible();
  await expect(reportDialog(page)).toHaveCount(0);
  await expect(foldButton(message)).toBeVisible();
  expect((await client().blocks.list()).map((b) => b.userId)).toContain(
    "demo-member",
  );
});

test("reports a post without blocking and folds only that post", async ({
  page,
}) => {
  const reported = await post(projectId, "通報だけする投稿です");
  const other = await post(projectId, "同じ人の別の投稿です");
  await login(page, `/?project=${projectId}&tab=chat`);
  const message = page.locator(`#message-${reported.id}`);
  await trigger(message).click();
  await menu(page)
    .getByRole("button", { name: "通報する", exact: true })
    .click();
  const dialog = reportDialog(page);
  await dialog.getByRole("radio", { name: "その他" }).check();
  await dialog
    .getByRole("checkbox", { name: "この人もブロックする" })
    .uncheck();
  const sent = page.waitForRequest("**/api/rpc/reports/create");
  await dialog.getByRole("button", { name: "通報を送信", exact: true }).click();
  expect((await sent).postDataJSON().json).toMatchObject({
    reason: "other",
    block: false,
  });
  await expect(page.getByText(SENT)).toBeVisible();
  const reportedFold = message.getByRole("button", {
    name: "通報した投稿 表示する",
    exact: true,
  });
  await expect(reportedFold).toBeVisible();
  await expect(page.locator(`#message-${other.id}`)).toContainText(
    "同じ人の別の投稿です",
  );
  await expect(
    page.locator(`#message-${other.id}`).getByRole("button", {
      name: /表示する/,
    }),
  ).toHaveCount(0);
  expect(await client().blocks.list()).toEqual([]);
  await page.reload();
  await expect(reportedFold).toBeVisible();
  await expect(
    page.locator(`#message-${other.id}`).getByRole("button", {
      name: /表示する/,
    }),
  ).toHaveCount(0);
});

test("offers no menu on my own post or a deleted post", async ({ page }) => {
  const mine = await post(
    projectId,
    "自分の投稿にはメニューが出ません",
    undefined,
    "demo-owner",
  );
  const gone = await post(projectId, "あとで削除する投稿です");
  await client("demo-member").messages.delete({
    id: gone.id,
    version: 1,
    operationId: crypto.randomUUID(),
  });
  const live = await post(projectId, "メニューが出る投稿です");
  await login(page, `/?project=${projectId}&tab=chat`);
  await expect(trigger(page.locator(`#message-${live.id}`))).toBeVisible();
  await expect(page.locator(`#message-${mine.id}`)).toContainText(
    "自分の投稿にはメニューが出ません",
  );
  await expect(trigger(page.locator(`#message-${mine.id}`))).toHaveCount(0);
  await expect(page.locator(`#message-${gone.id}`)).toContainText(
    "このメッセージは削除されました。",
  );
  await expect(trigger(page.locator(`#message-${gone.id}`))).toHaveCount(0);
});

async function openFriendList(page: Page) {
  await page.getByRole("button", { name: "設定を開く", exact: true }).click();
  await page
    .getByRole("dialog", { name: "設定", exact: true })
    .getByRole("button", { name: "ともだちリスト", exact: true })
    .click();
  return page.getByRole("dialog", { name: "ともだちリスト", exact: true });
}
// Block from the open menu: the confirmation names the person and explains it.
async function confirmBlock(page: Page, name = MEMBER, notice = true) {
  await menu(page, name)
    .getByRole("button", { name: "ブロックする", exact: true })
    .click();
  const confirm = blockDialog(page, name);
  await expect(confirm).toContainText(
    "相手の投稿は畳んで表示され、相手からの通知と招待が届かなくなります。タスクやプロジェクトの共有はそのままです。相手には知らされません。解除は「設定」→「ブロック中のユーザー」からできます。",
  );
  await confirm
    .getByRole("button", { name: "ブロックする", exact: true })
    .click();
  if (notice) await expect(page.getByText("ブロックしました")).toBeVisible();
  await expect(confirm).toHaveCount(0);
  expect((await client().blocks.list()).map((b) => b.userId)).toEqual([
    "demo-member",
  ]);
}
// Once blocked, the menu has no block action and the report has no block option.
async function expectBlockedMenu(page: Page, opener: Locator) {
  await opener.click();
  await expect(menu(page)).toBeVisible();
  await expect(
    menu(page).getByRole("button", { name: "ブロックする", exact: true }),
  ).toHaveCount(0);
  await menu(page)
    .getByRole("button", { name: "通報する", exact: true })
    .click();
  await expect(reportDialog(page)).toBeVisible();
  await expect(
    reportDialog(page).getByRole("checkbox", { name: "この人もブロックする" }),
  ).toHaveCount(0);
  await reportDialog(page).getByRole("radio", { name: "スパム" }).check();
  const sent = page.waitForRequest("**/api/rpc/reports/create");
  await reportDialog(page)
    .getByRole("button", { name: "通報を送信", exact: true })
    .click();
  expect((await sent).postDataJSON().json).toMatchObject({ block: false });
  await expect(page.getByText(SENT)).toBeVisible();
}

test("blocks a person from the member list", async ({ page }) => {
  await login(page, `/?project=${projectId}`);
  await page
    .getByRole("button", { name: "プロジェクトの設定", exact: true })
    .click();
  const settings = page.getByRole("dialog", {
    name: "プロジェクトの設定",
    exact: true,
  });
  const opener = settings.getByRole("button", {
    name: `${MEMBER}の通報・ブロック`,
    exact: true,
  });
  await opener.click();
  const addFriend = settings.getByRole("button", {
    name: `${MEMBER}をともだちリストに追加`,
    exact: true,
  });
  await expect(addFriend).toBeVisible();
  await menu(page)
    .getByRole("button", { name: "通報する", exact: true })
    .click();
  await expect(
    reportDialog(page).getByRole("checkbox", { name: "この人もブロックする" }),
  ).toBeVisible();
  await reportDialog(page)
    .getByRole("button", { name: "戻る", exact: true })
    .click();
  await confirmBlock(page);
  // The server refuses to add a blocked person, so the button goes away.
  await expect(addFriend).toHaveCount(0);
  await expectBlockedMenu(page, opener);
});

test("blocks a saved friend from the friend list and drops the row", async ({
  page,
}) => {
  await client().friends.add({
    projectId,
    userId: "demo-member",
    operationId: crypto.randomUUID(),
  });
  await rememberFriend((friend) => friend.userId === "demo-member");
  await login(page, `/?project=${projectId}&tab=chat`);
  const list = await openFriendList(page);
  const row = list
    .locator(".member-row")
    .filter({ has: page.getByRole("button", { name: /リストから外す/ }) })
    .filter({ hasText: MEMBER });
  await row
    .getByRole("button", { name: `${MEMBER}の通報・ブロック`, exact: true })
    .click();
  await confirmBlock(page);
  // Blocking removes the friend row; the outcome stays on the dialog.
  await expect(row).toHaveCount(0);
  await expect(list.getByRole("status")).toHaveText("ブロックしました");
  // The blocked person is no longer offered as an add either.
  await expect(teamSection(list)).not.toContainText(MEMBER);
  await expect(
    list.getByRole("button", { name: "追加済み", exact: true }),
  ).toHaveCount(0);
});

test("a blocked teammate is not offered ともだちリストに追加", async ({
  page,
}) => {
  await block();
  await login(page, `/?project=${projectId}`);
  await page
    .getByRole("button", { name: "プロジェクトの設定", exact: true })
    .click();
  const settings = page.getByRole("dialog", {
    name: "プロジェクトの設定",
    exact: true,
  });
  const memberRow = settings.locator(".member-row").filter({ hasText: MEMBER });
  await expect(memberRow).toBeVisible();
  await expect(
    memberRow.getByRole("button", { name: `${MEMBER}をともだちリストに追加` }),
  ).toHaveCount(0);
  // The safety menu stays: a blocked person can still be reported.
  await expect(
    memberRow.getByRole("button", { name: `${MEMBER}の通報・ブロック` }),
  ).toBeVisible();
  await page.goto(`/?project=${projectId}&tab=chat`);
  const list = await openFriendList(page);
  await expect(
    list.getByRole("heading", { name: "チームのメンバー" }),
  ).toBeVisible();
  await expect(teamSection(list)).not.toContainText(MEMBER);
});

test("blocks the sender of a received invitation and hides the invitation", async ({
  page,
}) => {
  const inviteName = `招待を届ける ${crypto.randomUUID().slice(0, 6)}`;
  const other = await client("demo-member").projects.create({
    workspaceId: "workspace-main",
    name: inviteName,
    color: "#725bd4",
    operationId: crypto.randomUUID(),
  });
  await client("demo-member").invitations.create({
    projectId: other.id,
    email: "owner@example.test",
    operationId: crypto.randomUUID(),
  });
  await login(page, `/?project=${projectId}&tab=chat`);
  const list = await openFriendList(page);
  const invitation = list
    .locator(".friend-invitation")
    .filter({ hasText: inviteName });
  await expect(invitation).toContainText(`${MEMBER}さんからの招待`);
  await invitation
    .getByRole("button", { name: `${MEMBER}の通報・ブロック`, exact: true })
    .click();
  await confirmBlock(page);
  // A blocked sender's invitation no longer arrives.
  await expect(invitation).toHaveCount(0);
  await expect(list.getByRole("status")).toHaveText("ブロックしました");
});

// Report with the block option left on: the row goes away, the text stays.
async function reportAndBlock(page: Page, opener: Locator) {
  await opener.click();
  await menu(page)
    .getByRole("button", { name: "通報する", exact: true })
    .click();
  await reportDialog(page).getByRole("radio", { name: "スパム" }).check();
  await expect(
    reportDialog(page).getByRole("checkbox", { name: "この人もブロックする" }),
  ).toBeChecked();
  await reportDialog(page)
    .getByRole("button", { name: "通報を送信", exact: true })
    .click();
}

test("a report with block from a friend row leaves its confirmation after the row is gone", async ({
  page,
}) => {
  await client().friends.add({
    projectId,
    userId: "demo-member",
    operationId: crypto.randomUUID(),
  });
  await rememberFriend((friend) => friend.userId === "demo-member");
  await login(page, `/?project=${projectId}&tab=chat`);
  const list = await openFriendList(page);
  const row = list
    .locator(".member-row")
    .filter({ has: page.getByRole("button", { name: /リストから外す/ }) })
    .filter({ hasText: MEMBER });
  await reportAndBlock(
    page,
    row.getByRole("button", { name: `${MEMBER}の通報・ブロック`, exact: true }),
  );
  await expect(row).toHaveCount(0);
  await expect(list.getByRole("status")).toHaveText(SENT);
  expect((await client().blocks.list()).map((b) => b.userId)).toEqual([
    "demo-member",
  ]);
});

test("a later failure replaces the outcome shown on the friends dialog", async ({
  page,
}) => {
  await client().friends.add({
    projectId,
    userId: "demo-member",
    operationId: crypto.randomUUID(),
  });
  await rememberFriend((friend) => friend.userId === "demo-member");
  const invite = await client().invitations.create({
    projectId,
    email: "no-account@example.test",
    operationId: crypto.randomUUID(),
  });
  await client().friends.add({
    invitationId: invite.id,
    operationId: crypto.randomUUID(),
  });
  await rememberFriend((friend) => friend.email === "no-account@example.test");
  await page.route("**/api/rpc/friends/remove", (route) =>
    route.fulfill({
      status: 500,
      contentType: "application/json",
      body: JSON.stringify({
        json: {
          defined: false,
          code: "INTERNAL_SERVER_ERROR",
          status: 500,
          message: "ともだちリストから外せませんでした。",
        },
      }),
    }),
  );
  await login(page, `/?project=${projectId}&tab=chat`);
  const list = await openFriendList(page);
  const row = list
    .locator(".member-row")
    .filter({ has: page.getByRole("button", { name: /リストから外す/ }) })
    .filter({ hasText: MEMBER });
  await row
    .getByRole("button", { name: `${MEMBER}の通報・ブロック`, exact: true })
    .click();
  await confirmBlock(page);
  await expect(list.getByRole("status")).toHaveText("ブロックしました");
  // Another friend is still listed, so a different action can fail.
  await list
    .locator(".member-row")
    .filter({ hasText: "no-account@example.test" })
    .filter({ has: page.getByRole("button", { name: /リストから外す/ }) })
    .getByRole("button", { name: /リストから外す/ })
    .click();
  await expect(list.getByRole("alert")).toContainText(
    "ともだちリストから外せませんでした。",
  );
  await expect(list.getByRole("status")).toHaveCount(0);
});

test("a report with block from a received invitation leaves its confirmation after the invitation is gone", async ({
  page,
}) => {
  const inviteName = `招待を届ける ${crypto.randomUUID().slice(0, 6)}`;
  const other = await client("demo-member").projects.create({
    workspaceId: "workspace-main",
    name: inviteName,
    color: "#725bd4",
    operationId: crypto.randomUUID(),
  });
  await client("demo-member").invitations.create({
    projectId: other.id,
    email: "owner@example.test",
    operationId: crypto.randomUUID(),
  });
  await login(page, `/?project=${projectId}&tab=chat`);
  const list = await openFriendList(page);
  const invitation = list
    .locator(".friend-invitation")
    .filter({ hasText: inviteName });
  await reportAndBlock(
    page,
    invitation.getByRole("button", {
      name: `${MEMBER}の通報・ブロック`,
      exact: true,
    }),
  );
  await expect(invitation).toHaveCount(0);
  await expect(list.getByRole("status")).toHaveText(SENT);
});

test("a received invitation without a sender has no menu and does not crash", async ({
  page,
}) => {
  const inviteName = `送り主不明 ${crypto.randomUUID().slice(0, 6)}`;
  const other = await client("demo-member").projects.create({
    workspaceId: "workspace-main",
    name: inviteName,
    color: "#725bd4",
    operationId: crypto.randomUUID(),
  });
  await client("demo-member").invitations.create({
    projectId: other.id,
    email: "owner@example.test",
    operationId: crypto.randomUUID(),
  });
  // The response is an oRPC envelope: the data sits under "json".
  await page.route("**/api/rpc/invitations/received", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    for (const invitation of body.json.invitations) invitation.inviter = null;
    await route.fulfill({ response, json: body });
  });
  await login(page, `/?project=${projectId}&tab=chat`);
  const list = await openFriendList(page);
  const invitation = list
    .locator(".friend-invitation")
    .filter({ hasText: inviteName });
  await expect(invitation).toContainText("メンバーさんからの招待");
  await expect(
    invitation.getByRole("button", { name: "参加する" }),
  ).toBeEnabled();
  await expect(
    invitation.getByRole("button", { name: /通報・ブロック/ }),
  ).toHaveCount(0);
  await expect(
    list.getByRole("heading", { name: "ともだちリスト" }),
  ).toBeVisible();
});

test("offers no menu on a friend without an account", async ({ page }) => {
  const invite = await client().invitations.create({
    projectId,
    email: "no-account@example.test",
    operationId: crypto.randomUUID(),
  });
  await client().friends.add({
    invitationId: invite.id,
    operationId: crypto.randomUUID(),
  });
  await rememberFriend((friend) => friend.email === "no-account@example.test");
  await login(page, `/?project=${projectId}&tab=chat`);
  const list = await openFriendList(page);
  const row = list
    .locator(".member-row")
    .filter({ hasText: "no-account@example.test" })
    .filter({ has: page.getByRole("button", { name: /リストから外す/ }) });
  await expect(row).toBeVisible();
  await expect(row.getByRole("button", { name: /通報・ブロック/ })).toHaveCount(
    0,
  );
});

test("keeps the form and shows the error when a report is refused", async ({
  page,
}) => {
  const root = await post(projectId, "通報が断られる投稿です");
  await page.route("**/api/rpc/reports/create", (route) =>
    route.fulfill({
      status: 429,
      contentType: "application/json",
      body: JSON.stringify({
        json: {
          defined: false,
          code: "TOO_MANY_REQUESTS",
          status: 429,
          message: "通報の数が上限に達しました。時間をおいてください。",
        },
      }),
    }),
  );
  await login(page, `/?project=${projectId}&tab=chat`);
  const message = page.locator(`#message-${root.id}`);
  await trigger(message).click();
  await menu(page)
    .getByRole("button", { name: "通報する", exact: true })
    .click();
  const dialog = reportDialog(page);
  await dialog.getByRole("radio", { name: "嫌がらせ・いじめ" }).check();
  await dialog.getByLabel("詳しい内容（任意）").fill("書きかけの内容");
  await dialog.getByRole("button", { name: "通報を送信", exact: true }).click();
  await expect(dialog.getByRole("alert")).toHaveText(
    "通報の数が上限に達しました。時間をおいてください。",
  );
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("詳しい内容（任意）")).toHaveValue(
    "書きかけの内容",
  );
  await expect(
    dialog.getByRole("radio", { name: "嫌がらせ・いじめ" }),
  ).toBeChecked();
  await expect(
    dialog.getByRole("button", { name: "通報を送信", exact: true }),
  ).toBeEnabled();
  await expect(page.getByText(SENT)).toHaveCount(0);
  await expect(foldButton(message)).toHaveCount(0);
});

test("keeps a half-written report when the dialog is closed, and clears it after a send", async ({
  page,
}) => {
  const root = await post(projectId, "書きかけを残す投稿です");
  await login(page, `/?project=${projectId}&tab=chat`);
  const message = page.locator(`#message-${root.id}`);
  const openReport = async () => {
    await trigger(message).click();
    await menu(page)
      .getByRole("button", { name: "通報する", exact: true })
      .click();
    return reportDialog(page);
  };
  let dialog = await openReport();
  await dialog.getByRole("radio", { name: "嫌がらせ・いじめ" }).check();
  await dialog.getByLabel("詳しい内容（任意）").fill("書きかけの内容");
  await dialog
    .getByRole("checkbox", { name: "この人もブロックする" })
    .uncheck();
  // A tap on the backdrop closes the dialog but keeps the draft.
  await page.mouse.click(2, 2);
  await expect(dialog).toHaveCount(0);
  dialog = await openReport();
  await expect(dialog.getByLabel("詳しい内容（任意）")).toHaveValue(
    "書きかけの内容",
  );
  await expect(
    dialog.getByRole("radio", { name: "嫌がらせ・いじめ" }),
  ).toBeChecked();
  await expect(
    dialog.getByRole("checkbox", { name: "この人もブロックする" }),
  ).not.toBeChecked();
  // So does the back button.
  await dialog.getByRole("button", { name: "戻る", exact: true }).click();
  await menu(page)
    .getByRole("button", { name: "通報する", exact: true })
    .click();
  await expect(dialog.getByLabel("詳しい内容（任意）")).toHaveValue(
    "書きかけの内容",
  );
  await dialog.getByRole("button", { name: "通報を送信", exact: true }).click();
  await expect(page.getByText(SENT)).toBeVisible();
  await expect(dialog).toHaveCount(0);
  // After a send the next report starts empty.
  dialog = await openReport();
  await expect(dialog.getByLabel("詳しい内容（任意）")).toHaveValue("");
  await expect(
    dialog.getByRole("radio", { name: "嫌がらせ・いじめ" }),
  ).not.toBeChecked();
  await expect(
    dialog.getByRole("checkbox", { name: "この人もブロックする" }),
  ).toBeChecked();
});

test("keeps the form when the post was deleted before the report was sent", async ({
  page,
}) => {
  const root = await post(projectId, "送る前に消される投稿です");
  let stalled = false;
  await page.route("**/api/rpc/snapshot", async (route) => {
    // Once the form is open, the page keeps showing the post, as on a slow
    // connection; otherwise the refresh would remove the form with the post.
    if (stalled) await new Promise((resolve) => setTimeout(resolve, 8000));
    await route.continue().catch(() => undefined);
  });
  await login(page, `/?project=${projectId}&tab=chat`);
  const message = page.locator(`#message-${root.id}`);
  await expect(message).toBeVisible();
  await page.waitForLoadState("networkidle");
  await trigger(message).click();
  await menu(page)
    .getByRole("button", { name: "通報する", exact: true })
    .click();
  const dialog = reportDialog(page);
  await dialog.getByRole("radio", { name: "スパム" }).check();
  await dialog.getByLabel("詳しい内容（任意）").fill("消された投稿への内容");
  // The author deletes the post while the form is open; the server answers
  // with its own not-found text.
  stalled = true;
  await client("demo-member").messages.delete({
    id: root.id,
    version: 1,
    operationId: crypto.randomUUID(),
  });
  await dialog.getByRole("button", { name: "通報を送信", exact: true }).click();
  await expect(dialog.getByRole("alert")).toHaveText("見つかりません");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel("詳しい内容（任意）")).toHaveValue(
    "消された投稿への内容",
  );
  await expect(dialog.getByRole("radio", { name: "スパム" })).toBeChecked();
  await expect(
    dialog.getByRole("button", { name: "通報を送信", exact: true }),
  ).toBeEnabled();
  await expect(page.getByText(SENT)).toHaveCount(0);
});

test("retries a failed report with the same operation id and sends one request per tap", async ({
  page,
}) => {
  const root = await post(projectId, "通報をやり直す投稿です");
  const ids: string[] = [];
  await page.route("**/api/rpc/reports/create", async (route) => {
    ids.push(route.request().postDataJSON().json.operationId);
    await new Promise((resolve) => setTimeout(resolve, 400));
    if (ids.length === 1) await route.abort();
    else await route.continue();
  });
  await login(page, `/?project=${projectId}&tab=chat`);
  const message = page.locator(`#message-${root.id}`);
  await trigger(message).click();
  await menu(page)
    .getByRole("button", { name: "通報する", exact: true })
    .click();
  const dialog = reportDialog(page);
  await dialog.getByRole("radio", { name: "スパム" }).check();
  const submit = dialog.getByRole("button", {
    name: "通報を送信",
    exact: true,
  });
  await submit.click();
  await expect(
    dialog.getByRole("button", { name: "送信中…", exact: true }),
  ).toBeDisabled();
  await expect(dialog.getByRole("alert")).toHaveText(
    "通信できませんでした。接続を確かめて、もう一度お試しください。",
  );
  await expect(submit).toBeEnabled();
  // A double tap still sends one request.
  await submit.dblclick();
  await expect(page.getByText(SENT)).toBeVisible();
  expect(ids).toHaveLength(2);
  expect(ids[1]).toBe(ids[0]);
});

test("a post revealed before it was reported or blocked folds again, without the task button", async ({
  page,
}) => {
  const first = await post(projectId, "通報してから開く投稿です");
  await block();
  const second = await post(projectId, "ブロック済みで開く投稿です");
  await login(page, `/?project=${projectId}&tab=chat`);
  // Reveal a blocked post, then report it: it folds again.
  const blocked = page.locator(`#message-${second.id}`);
  await foldButton(blocked).click();
  await expect(taskButton(blocked)).toBeVisible();
  await trigger(blocked).click();
  await menu(page)
    .getByRole("button", { name: "通報する", exact: true })
    .click();
  await reportDialog(page).getByRole("radio", { name: "スパム" }).check();
  await reportDialog(page)
    .getByRole("button", { name: "通報を送信", exact: true })
    .click();
  await expect(page.getByText(SENT)).toBeVisible();
  await expect(foldButton(blocked)).toHaveAttribute("aria-expanded", "false");
  await expect(blocked.getByText("ブロック済みで開く投稿です")).toHaveCount(0);
  await expect(taskButton(blocked)).toHaveCount(0);
  // Reveal a post that is only reported, then block its author: it folds again.
  const reportedOnly = page.locator(`#message-${first.id}`);
  await client().blocks.remove({
    userId: "demo-member",
    operationId: crypto.randomUUID(),
  });
  await page.reload();
  await expect(
    reportedOnly.getByText("通報してから開く投稿です"),
  ).toBeVisible();
  await trigger(reportedOnly).click();
  await menu(page)
    .getByRole("button", { name: "通報する", exact: true })
    .click();
  await reportDialog(page).getByRole("radio", { name: "スパム" }).check();
  await reportDialog(page)
    .getByRole("checkbox", { name: "この人もブロックする" })
    .uncheck();
  await reportDialog(page)
    .getByRole("button", { name: "通報を送信", exact: true })
    .click();
  await expect(
    reportedOnly.getByRole("button", { name: "通報した投稿 表示する" }),
  ).toBeVisible();
  await reportedOnly
    .getByRole("button", { name: "通報した投稿 表示する" })
    .click();
  await expect(taskButton(reportedOnly)).toBeVisible();
  await trigger(reportedOnly).click();
  await confirmBlock(page);
  await expect(foldButton(reportedOnly)).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(taskButton(reportedOnly)).toHaveCount(0);
});

test("a folded post keeps its attachment hidden until it is opened", async ({
  page,
}) => {
  const attachmentId = await upload(projectId);
  const root = await client("demo-member").messages.create({
    projectId,
    body: "添付つきでブロックされた投稿です",
    attachmentIds: [attachmentId],
    operationId: crypto.randomUUID(),
  });
  await block();
  await login(page, `/?project=${projectId}&tab=chat`);
  const message = page.locator(`#message-${root.id}`);
  await expect(foldButton(message)).toBeVisible();
  await expect(message.locator(".attachment-link")).toHaveCount(0);
  await expect(message.getByText("hidden-notes.pdf")).toHaveCount(0);
  await foldButton(message).click();
  await expect(message.locator(".attachment-link")).toContainText(
    "hidden-notes.pdf",
  );
});

test("the menu opens on a folded post and is disabled while offline", async ({
  page,
  context,
}) => {
  const root = await post(projectId, "畳んだ投稿でもメニューを開けます");
  await block();
  await login(page, `/?project=${projectId}&tab=chat`);
  const message = page.locator(`#message-${root.id}`);
  await expect(foldButton(message)).toBeVisible();
  await expect(trigger(message)).toBeEnabled();
  await context.setOffline(true);
  await expect(page.locator(".offline-banner")).toBeVisible();
  await expect(trigger(message)).toBeDisabled();
  await context.setOffline(false);
  await expect(trigger(message)).toBeEnabled();
});

test("a dialog opened from the project settings closes alone", async ({
  page,
}) => {
  await login(page, `/?project=${projectId}`);
  await page
    .getByRole("button", { name: "プロジェクトの設定", exact: true })
    .click();
  const settings = page.getByRole("dialog", {
    name: "プロジェクトの設定",
    exact: true,
  });
  const opener = settings.getByRole("button", {
    name: `${MEMBER}の通報・ブロック`,
    exact: true,
  });
  await opener.click();
  await expect(menu(page)).toBeVisible();
  // A click inside the inner dialog leaves both open; Escape closes the top one.
  await menu(page).getByRole("heading").click();
  await expect(menu(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
  await expect(settings).toBeVisible();
  await expect(opener).toBeFocused();
  // The inner backdrop closes only the inner dialog.
  await opener.click();
  await expect(menu(page)).toBeVisible();
  await page.mouse.click(2, 2);
  await expect(menu(page)).toHaveCount(0);
  await expect(settings).toBeVisible();
  // The inner close button as well.
  await opener.click();
  await menu(page).getByRole("button", { name: "閉じる", exact: true }).click();
  await expect(menu(page)).toHaveCount(0);
  await expect(settings).toBeVisible();
  // Deeper still: the report dialog is a view of the same dialog.
  await opener.click();
  await menu(page)
    .getByRole("button", { name: "通報する", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(reportDialog(page)).toHaveCount(0);
  await expect(settings).toBeVisible();
});

test("blocks the author of a post whose author left the project", async ({
  page,
}) => {
  const root = await post(projectId, "抜けた人の投稿です");
  await client().projects.removeMember({
    projectId,
    userId: "demo-member",
    operationId: crypto.randomUUID(),
  });
  await login(page, `/?project=${projectId}&tab=chat`);
  const message = page.locator(`#message-${root.id}`);
  await expect(message).toContainText("元メンバー");
  await trigger(message).click();
  await expect(menu(page, "元メンバー")).toBeVisible();
  await confirmBlock(page, "元メンバー");
  await expect(foldButton(message)).toBeVisible();
});

test("the dialog stays usable while the snapshot refresh is stalled", async ({
  page,
}) => {
  const root = await post(projectId, "更新が遅い間も操作できる投稿です");
  await login(page, `/?project=${projectId}&tab=chat`);
  const message = page.locator(`#message-${root.id}`);
  let stalled = false;
  await page.route("**/api/rpc/snapshot", async (route) => {
    if (stalled) await new Promise((resolve) => setTimeout(resolve, 6000));
    await route.continue().catch(() => undefined);
  });
  await trigger(message).click();
  await menu(page)
    .getByRole("button", { name: "通報する", exact: true })
    .click();
  await reportDialog(page).getByRole("radio", { name: "スパム" }).check();
  stalled = true;
  await reportDialog(page)
    .getByRole("button", { name: "通報を送信", exact: true })
    .click();
  await expect(page.getByText(SENT)).toBeVisible();
  await expect(reportDialog(page)).toHaveCount(0);
  // While the refresh is pending: reopen, then close with Escape and with ✕.
  await trigger(message).click();
  await expect(menu(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
  await trigger(message).click();
  await menu(page).getByRole("button", { name: "閉じる", exact: true }).click();
  await expect(menu(page)).toHaveCount(0);
  // And the next action can be sent, not silently dropped.
  await trigger(message).click();
  await menu(page)
    .getByRole("button", { name: "ブロックする", exact: true })
    .click();
  await blockDialog(page)
    .getByRole("button", { name: "ブロックする", exact: true })
    .click();
  await expect(page.getByText("ブロックしました")).toBeVisible();
});

// A toast would sit under the backdrop of the dialog it came from, so the
// confirmation is shown in the dialog, above the backdrop.
for (const viewport of [
  { width: 1440, height: 1000 },
  { width: 375, height: 760 },
]) {
  test(`a report sent from the project settings shows its confirmation inside the dialog at ${viewport.width}px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await login(page, `/?project=${projectId}`);
    await page
      .getByRole("button", { name: "プロジェクトの設定", exact: true })
      .click();
    const settings = page.getByRole("dialog", {
      name: "プロジェクトの設定",
      exact: true,
    });
    await settings
      .getByRole("button", { name: `${MEMBER}の通報・ブロック`, exact: true })
      .click();
    await menu(page)
      .getByRole("button", { name: "通報する", exact: true })
      .click();
    await reportDialog(page).getByRole("radio", { name: "スパム" }).check();
    await reportDialog(page)
      .getByRole("button", { name: "通報を送信", exact: true })
      .click();
    const notice = settings.getByRole("status").filter({ hasText: SENT });
    await expect(notice).toBeVisible();
    await notice.scrollIntoViewIfNeeded();
    const onTop = await notice.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const hit = document.elementFromPoint(
        box.left + box.width / 2,
        box.top + box.height / 2,
      );
      return !!hit && element.contains(hit);
    });
    expect(onTop).toBe(true);
    // No toast is sent from inside a dialog: it would be covered.
    await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
  });
}

const EMPTY_BLOCKS = "ブロック中のユーザーはいません。";
const unblockButton = (scope: ReturnType<Page["locator"]>) =>
  scope.getByRole("button", {
    name: `${MEMBER}のブロックを解除`,
    exact: true,
  });
async function openBlockedUsers(page: Page) {
  const settings = await openSettings(page);
  await settings
    .getByRole("button", { name: "ブロック中のユーザー", exact: true })
    .click();
  return settings;
}
const rpcError = (message: string) => ({
  status: 500,
  contentType: "application/json",
  body: JSON.stringify({
    json: {
      defined: false,
      code: "INTERNAL_SERVER_ERROR",
      status: 500,
      message,
    },
  }),
});

test("lists blocked people in settings and unblocks one", async ({ page }) => {
  const root = await post(projectId, ROOT_TEXT);
  await block();
  // The sync socket never notifies, so only the unblock's own reload can
  // refresh the snapshot.
  await page.routeWebSocket(/\/api\/sync(?:\?|$)/, (socket) => {
    socket.onMessage((message) => {
      if (message === "ping") socket.send("pong");
    });
  });
  await login(page, `/?project=${projectId}&tab=chat`);
  const message = page.locator(`#message-${root.id}`);
  await expect(foldButton(message)).toBeVisible();
  const settings = await openBlockedUsers(page);
  const row = settings.locator(".member-row").filter({ hasText: MEMBER });
  await expect(row).toBeVisible();
  await expect(row.locator(".avatar")).toHaveAttribute("title", MEMBER);
  await expect(row.locator(".avatar")).toHaveText(MEMBER.slice(0, 1));
  await expect(unblockButton(settings)).toHaveText("解除");
  const reloaded = page.waitForRequest("**/api/rpc/snapshot");
  await unblockButton(settings).click();
  await reloaded;
  await expect(row).toHaveCount(0);
  await expect(settings.getByText(EMPTY_BLOCKS)).toBeVisible();
  // No toast is sent from inside a dialog: it would be covered.
  await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
  await settings
    .getByRole("button", { name: "設定に戻る", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  await expect(foldButton(message)).toHaveCount(0);
  await expect(message.getByText(ROOT_TEXT)).toBeVisible();
});

test("shows the error and a retry when the list cannot be read", async ({
  page,
}) => {
  await block();
  let fail = true;
  await page.route("**/api/rpc/blocks/list", (route) =>
    fail
      ? route.fulfill(rpcError("ブロック一覧を読み込めませんでした。"))
      : route.continue(),
  );
  await login(page, `/?project=${projectId}&tab=chat`);
  const settings = await openBlockedUsers(page);
  await expect(settings.getByRole("alert")).toContainText(
    "ブロック一覧を読み込めませんでした。",
  );
  await expect(unblockButton(settings)).toHaveCount(0);
  fail = false;
  await settings.getByRole("button", { name: "再試行", exact: true }).click();
  await expect(unblockButton(settings)).toBeVisible();
  await expect(settings.getByRole("alert")).toHaveCount(0);
});

test("a failed unblock keeps the row and shows the error, and the retry reuses the operation id", async ({
  page,
}) => {
  await block();
  const ids: string[] = [];
  await page.route("**/api/rpc/blocks/remove", async (route) => {
    ids.push(route.request().postDataJSON().json.operationId);
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (ids.length === 1)
      await route.fulfill(rpcError("解除できませんでした。"));
    else await route.continue();
  });
  await login(page, `/?project=${projectId}&tab=chat`);
  const settings = await openBlockedUsers(page);
  const button = unblockButton(settings);
  await button.click();
  await expect(button).toBeDisabled();
  await expect(settings.getByRole("alert")).toContainText(
    "解除できませんでした。",
  );
  await expect(button).toBeEnabled();
  await expect(settings.getByText(EMPTY_BLOCKS)).toHaveCount(0);
  // A double tap still sends one request.
  await button.dblclick();
  await expect(settings.getByText(EMPTY_BLOCKS)).toBeVisible();
  await expect(settings.getByRole("alert")).toHaveCount(0);
  expect(ids).toHaveLength(2);
  expect(ids[1]).toBe(ids[0]);
});

test("the unblock button is disabled while offline", async ({
  page,
  context,
}) => {
  await block();
  await login(page, `/?project=${projectId}&tab=chat`);
  const settings = await openBlockedUsers(page);
  await expect(unblockButton(settings)).toBeEnabled();
  await context.setOffline(true);
  await expect(page.locator(".offline-banner")).toBeVisible();
  await expect(unblockButton(settings)).toBeDisabled();
  await context.setOffline(false);
  await expect(unblockButton(settings)).toBeEnabled();
});

test("two blocked people unblock independently, each with its own operation id", async ({
  page,
}) => {
  const invite = await client().invitations.create({
    projectId,
    email: "outsider@example.test",
    operationId: crypto.randomUUID(),
  });
  await client("demo-outsider").invitations.accept({
    token: new URL(invite.url).hash.slice("#invite=".length),
    operationId: crypto.randomUUID(),
  });
  const OTHER = (await client().snapshot()).people.find(
    (person) => person.id === "demo-outsider" && person.projectId === projectId,
  )?.name;
  if (!OTHER) throw new Error("Expected invited member");
  await block();
  await client().blocks.add({
    userId: "demo-outsider",
    operationId: crypto.randomUUID(),
  });
  const calls: { userId: string; operationId: string }[] = [];
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/rpc/blocks/remove", async (route) => {
    const { userId, operationId } = route.request().postDataJSON().json;
    calls.push({ userId, operationId });
    if (
      userId === "demo-member" &&
      calls.filter((call) => call.userId === userId).length === 1
    ) {
      await held;
      await route.fulfill(rpcError("解除できませんでした。"));
    } else await route.continue();
  });
  await login(page, `/?project=${projectId}&tab=chat`);
  const settings = await openBlockedUsers(page);
  const rowOf = (name: string) =>
    settings.locator(".member-row").filter({ hasText: name });
  const buttonOf = (name: string) =>
    settings.getByRole("button", {
      name: `${name}のブロックを解除`,
      exact: true,
    });
  await expect(rowOf(MEMBER).locator(".avatar")).toHaveAttribute(
    "title",
    MEMBER,
  );
  await expect(rowOf(OTHER).locator(".avatar")).toHaveAttribute("title", OTHER);

  // A is pending; B is not affected and unblocks on its own.
  await buttonOf(MEMBER).click();
  await expect(buttonOf(MEMBER)).toBeDisabled();
  await expect(buttonOf(OTHER)).toBeEnabled();
  await buttonOf(OTHER).click();
  await expect(rowOf(OTHER)).toHaveCount(0);
  await expect(buttonOf(MEMBER)).toBeDisabled();

  // A fails; the error names A and keeps its row.
  release();
  await expect(settings.getByRole("alert")).toContainText(MEMBER);
  await expect(settings.getByRole("alert")).not.toContainText(OTHER);
  await expect(rowOf(MEMBER)).toBeVisible();
  await expect(buttonOf(MEMBER)).toBeEnabled();

  // Retrying A reuses A's operation id, though B was unblocked in between.
  await buttonOf(MEMBER).click();
  await expect(rowOf(MEMBER)).toHaveCount(0);
  await expect(settings.getByText(EMPTY_BLOCKS)).toBeVisible();
  await expect(settings.getByRole("alert")).toHaveCount(0);
  const ids = calls.filter((call) => call.userId === "demo-member");
  expect(ids).toHaveLength(2);
  expect(ids[1].operationId).toBe(ids[0].operationId);
  const other = calls.filter((call) => call.userId === "demo-outsider");
  expect(other).toHaveLength(1);
  expect(other[0].operationId).not.toBe(ids[0].operationId);
});

test("a failed block retried from the dialog reuses its operation id", async ({
  page,
}) => {
  const root = await post(projectId, "ブロックをやり直す投稿です");
  const ids: string[] = [];
  await page.route("**/api/rpc/blocks/add", async (route) => {
    ids.push(route.request().postDataJSON().json.operationId);
    await new Promise((resolve) => setTimeout(resolve, 300));
    if (ids.length === 1)
      await route.fulfill(rpcError("ブロックできませんでした。"));
    else await route.continue();
  });
  await login(page, `/?project=${projectId}&tab=chat`);
  const message = page.locator(`#message-${root.id}`);
  await trigger(message).click();
  await menu(page)
    .getByRole("button", { name: "ブロックする", exact: true })
    .click();
  const confirm = blockDialog(page);
  const submit = confirm.getByRole("button", {
    name: "ブロックする",
    exact: true,
  });
  await submit.click();
  await expect(confirm.getByRole("alert")).toHaveText(
    "ブロックできませんでした。",
  );
  await expect(submit).toBeEnabled();
  expect(await client().blocks.list()).toEqual([]);
  // A double tap still sends one request.
  await submit.dblclick();
  await expect(page.getByText("ブロックしました")).toBeVisible();
  await expect(foldButton(message)).toBeVisible();
  expect(ids).toHaveLength(2);
  expect(ids[1]).toBe(ids[0]);
});

test("blocking again after an unblock sends a new request and blocks again", async ({
  page,
}) => {
  const root = await post(projectId, "もう一度ブロックする投稿です");
  const ids: string[] = [];
  await page.route("**/api/rpc/blocks/add", (route) => {
    ids.push(route.request().postDataJSON().json.operationId);
    return route.continue();
  });
  await login(page, `/?project=${projectId}&tab=chat`);
  const message = page.locator(`#message-${root.id}`);
  await trigger(message).click();
  await confirmBlock(page);
  await expect(foldButton(message)).toBeVisible();
  // Unblock from the settings, on the same page, so the same menu is reused.
  const settings = await openBlockedUsers(page);
  const reloaded = page.waitForRequest("**/api/rpc/snapshot");
  await unblockButton(settings).click();
  await reloaded;
  await expect(settings.getByText(EMPTY_BLOCKS)).toBeVisible();
  await settings
    .getByRole("button", { name: "設定に戻る", exact: true })
    .click();
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  await expect(foldButton(message)).toHaveCount(0);
  expect(await client().blocks.list()).toEqual([]);
  await trigger(message).click();
  await confirmBlock(page);
  await expect(foldButton(message)).toBeVisible();
  expect(ids).toHaveLength(2);
  expect(ids[1]).not.toBe(ids[0]);
});

test("the friends dialog scrolls a report's confirmation into view on a phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 760 });
  await client().friends.add({
    projectId,
    userId: "demo-member",
    operationId: crypto.randomUUID(),
  });
  await rememberFriend((friend) => friend.userId === "demo-member");
  // A long list: stand-in friends first, so the real row sits far below the top.
  await page.route("**/api/rpc/friends/list", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const fillers = Array.from({ length: 14 }, (_, index) => ({
      id: `filler-${index}`,
      email: `filler-${index}@example.test`,
      name: `ダミー${index}`,
      image: null,
      userId: null,
      createdAt: "2026-01-01T00:00:00.000Z",
    }));
    body.json.friends = [...fillers, ...body.json.friends];
    await route.fulfill({ response, json: body });
  });
  await login(page, `/?project=${projectId}&tab=chat`);
  const list = await openFriendList(page);
  const row = list
    .locator(".member-row")
    .filter({ has: page.getByRole("button", { name: /リストから外す/ }) })
    .filter({ hasText: MEMBER });
  await row.scrollIntoViewIfNeeded();
  const opener = row.getByRole("button", {
    name: `${MEMBER}の通報・ブロック`,
    exact: true,
  });
  await opener.click();
  await menu(page)
    .getByRole("button", { name: "通報する", exact: true })
    .click();
  await reportDialog(page).getByRole("radio", { name: "スパム" }).check();
  await reportDialog(page)
    .getByRole("checkbox", { name: "この人もブロックする" })
    .uncheck();
  await reportDialog(page)
    .getByRole("button", { name: "通報を送信", exact: true })
    .click();
  // Not blocked, so the row stays and the notice would sit above the fold.
  const status = list.getByRole("status");
  await expect(status).toHaveText(SENT);
  await expect(row).toBeVisible();
  await expect(status).toBeInViewport({ ratio: 1 });
});
