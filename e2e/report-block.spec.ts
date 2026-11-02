import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { expect, type Page, test } from "@playwright/test";
import type { AppRouterClient } from "../packages/api/src/routers/index";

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
test.afterEach(async () => {
  await client().blocks.remove({
    userId: "demo-member",
    operationId: crypto.randomUUID(),
  });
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
