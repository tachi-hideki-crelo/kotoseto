import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { expect, type Page, test } from "@playwright/test";
import type { AppRouterClient } from "../packages/api/src/routers/index";

const screenshots = "output/profile-home-chat/2026-10-11";
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
  "base64",
);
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
async function login(page: Page, url = "/", user = "demo-owner") {
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: user,
      url: test.info().project.use.baseURL ?? "http://127.0.0.1:8814",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.goto(url);
  await expect(page.locator(".content-tabs")).toBeVisible();
}
async function project(name: string) {
  const { id } = await client().projects.create({
    workspaceId: "workspace-main",
    name,
    description: "みんなで相談するプロジェクト",
    color: "#9580cf",
    operationId: crypto.randomUUID(),
  });
  const invitation = await client().invitations.create({
    projectId: id,
    email: "member@example.test",
    operationId: crypto.randomUUID(),
  });
  await client("demo-member").invitations.accept({
    token: new URL(invitation.url).hash.slice("#invite=".length),
    operationId: crypto.randomUUID(),
  });
  return id;
}
const post = (id: string, body: string) =>
  client("demo-member").messages.create({
    projectId: id,
    body,
    mentions: [],
    attachmentIds: [],
    operationId: crypto.randomUUID(),
  });
const unread = async (id: string) =>
  (await client().snapshot()).chatStates?.[id]?.unread;
const settings = async (page: Page) => {
  const sidebarOpen = await page.locator(".sidebar.sidebar-open").count();
  await page
    .getByRole("button", {
      name: sidebarOpen ? "自分のプロフィールを開く" : "プロフィールを開く",
      exact: true,
    })
    .click();
  return page.getByRole("dialog", { name: "プロフィール", exact: true });
};
async function restoreProfile() {
  const profile = await client().profile.get();
  await client().profile.save({
    name: null,
    avatarId: null,
    version: profile.version,
    operationId: crypto.randomUUID(),
  });
}

test("home chooses each project without reading others and shows per-project unread counts", async ({
  page,
}) => {
  const suffix = Date.now(),
    a = await project(`ホームの会話A ${suffix}`),
    b = await project(`ホームの会話B ${suffix}`);
  await post(a, "Aの最初の相談");
  await post(a, "Aの二つ目の相談");
  await post(b, "Bの相談");
  await login(page, "/?tab=chat");
  const picker = page.getByRole("region", {
    name: "プロジェクトのチャット",
    exact: true,
  });
  await expect(picker).toBeVisible();
  const optionA = picker.getByRole("button", {
    name: `ホームの会話A ${suffix}のチャット、未読2件`,
    exact: true,
  });
  await expect(optionA).toBeVisible();
  await expect(
    picker.getByRole("button", {
      name: `ホームの会話B ${suffix}のチャット、未読1件`,
      exact: true,
    }),
  ).toBeVisible();
  expect(await unread(a)).toBe(2);
  expect(await unread(b)).toBe(1);
  await expect(
    picker.getByText("非公開プロジェクト", { exact: true }),
  ).toHaveCount(0);
  await page.screenshot({
    path: `${screenshots}/desktop-project-picker.png`,
    fullPage: true,
    animations: "disabled",
  });
  await optionA.click();
  await expect(
    page.getByRole("button", { name: "メッセージを送る", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".chat-message")).toHaveCount(2);
  await expect.poll(() => unread(a)).toBe(0);
  expect(await unread(b)).toBe(1);
  await page
    .getByRole("button", { name: /^プロジェクトを選択：ホームの会話/ })
    .click();
  await expect(
    picker.getByRole("button", {
      name: `ホームの会話A ${suffix}のチャット`,
      exact: true,
    }),
  ).toBeVisible();
  await picker
    .getByRole("button", {
      name: `ホームの会話B ${suffix}のチャット、未読1件`,
      exact: true,
    })
    .click();
  await expect.poll(() => unread(b)).toBe(0);
  await post(a, "Bを開いている間に届いたAの相談");
  await page
    .getByRole("button", { name: /^プロジェクトを選択：ホームの会話/ })
    .click();
  await expect(
    picker.getByRole("button", {
      name: `ホームの会話A ${suffix}のチャット、未読1件`,
      exact: true,
    }),
  ).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(picker).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: `${screenshots}/mobile-project-picker.png`,
    fullPage: true,
    animations: "disabled",
  });
});

test("profile name and icon save independently, sync to another browser and persist after reload", async ({
  page,
  browser,
}) => {
  await restoreProfile();
  await login(page);
  const peerContext = await browser.newContext();
  try {
    const peer = await peerContext.newPage();
    await login(peer, "/?project=project-web&tab=chat", "demo-member");
    const dialog = await settings(page);
    await dialog
      .getByLabel("表示する名前", { exact: true })
      .fill("コトセトの新しい名前");
    await dialog.getByLabel("アイコン画像", { exact: true }).setInputFiles({
      name: "avatar.png",
      mimeType: "image/png",
      buffer: png,
    });
    await expect(
      dialog.getByRole("button", { name: "プロフィールを保存", exact: true }),
    ).toBeEnabled();
    await dialog
      .getByRole("button", { name: "プロフィールを保存", exact: true })
      .click();
    await expect(
      dialog.getByText("プロフィールを保存しました。", { exact: true }),
    ).toBeVisible();
    const saved = await client().profile.get();
    expect(saved.avatarId).toBeTruthy();
    await expect(
      peer
        .locator(".chat-message")
        .filter({ hasText: "新しいサイトの制作をここで進めていきましょう" }),
    ).toContainText("コトセトの新しい名前");
    const photo = peer
      .locator(`img[src="/api/profile/avatars/${saved.avatarId}"]`)
      .first();
    await expect(photo).toBeVisible();
    await expect
      .poll(() =>
        photo.evaluate(
          (element) =>
            element instanceof HTMLImageElement &&
            element.complete &&
            element.naturalWidth > 0,
        ),
      )
      .toBe(true);
    await page.screenshot({
      path: `${screenshots}/desktop-profile-settings.png`,
      animations: "disabled",
    });
    await page.mouse.click(4, 4);
    await expect(dialog).toHaveCount(0);
    await page.reload();
    const reopened = await settings(page);
    await expect(
      reopened.getByLabel("表示する名前", { exact: true }),
    ).toHaveValue("コトセトの新しい名前");
    await expect(
      reopened.getByRole("button", { name: "Googleの名前に戻す", exact: true }),
    ).toHaveCount(0);
    await expect(
      reopened.getByRole("button", {
        name: "Googleのアイコンに戻す",
        exact: true,
      }),
    ).toHaveCount(0);
    await reopened
      .getByLabel("表示する名前", { exact: true })
      .fill("名前だけ変更");
    await reopened
      .getByRole("button", { name: "プロフィールを保存", exact: true })
      .click();
    await expect(
      reopened.getByText("プロフィールを保存しました。", { exact: true }),
    ).toBeVisible();
    expect((await client().profile.get()).avatarId).toBe(saved.avatarId);
    await reopened.getByLabel("アイコン画像", { exact: true }).setInputFiles({
      name: "another-avatar.png",
      mimeType: "image/png",
      buffer: png,
    });
    await expect(
      reopened.getByRole("button", { name: "プロフィールを保存", exact: true }),
    ).toBeEnabled();
    await reopened
      .getByRole("button", { name: "プロフィールを保存", exact: true })
      .click();
    await expect(
      reopened.getByText("プロフィールを保存しました。", { exact: true }),
    ).toBeVisible();
    const iconOnly = await client().profile.get();
    expect(iconOnly.name).toBe("名前だけ変更");
    expect(iconOnly.avatarId).toBeTruthy();
    expect(iconOnly.avatarId).not.toBe(saved.avatarId);
  } finally {
    await restoreProfile();
    await peerContext.close();
  }
});

test("failed profile saves retain input and retry without duplicating, including after outside dismissal", async ({
  page,
}) => {
  await restoreProfile();
  await login(page);
  let blocked = true;
  await page.route("**/api/rpc/profile/save", (route) =>
    blocked ? route.abort() : route.continue(),
  );
  let dialog = await settings(page);
  await dialog.getByLabel("表示する名前", { exact: true }).fill("保存の再試行");
  await dialog
    .getByRole("button", { name: "プロフィールを保存", exact: true })
    .click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await expect(dialog.getByLabel("表示する名前", { exact: true })).toHaveValue(
    "保存の再試行",
  );
  blocked = false;
  await dialog
    .getByRole("button", { name: "プロフィールを保存", exact: true })
    .click();
  await expect(
    dialog.getByText("プロフィールを保存しました。", { exact: true }),
  ).toBeVisible();
  await page.mouse.click(4, 4);
  await expect(dialog).toHaveCount(0);
  dialog = await settings(page);
  await expect(dialog.getByLabel("表示する名前", { exact: true })).toHaveValue(
    "保存の再試行",
  );
  await restoreProfile();
});

test("all app dialogs dismiss outside but inside clicks and drags leave them open", async ({
  page,
}) => {
  await login(page, "/?project=project-web");
  for (const open of [
    () =>
      page
        .getByRole("button", { name: "タスクを追加", exact: true })
        .first()
        .click(),
    () =>
      page
        .getByRole("button", { name: "プロジェクトの設定", exact: true })
        .click(),
    () =>
      page
        .getByRole("button", { name: "タスク一覧の表示設定", exact: true })
        .click(),
    () => page.getByRole("button", { name: /^通知 \d+件$/ }).click(),
    () => page.getByRole("button", { name: "設定", exact: true }).click(),
    () =>
      page
        .getByRole("button", { name: "プロジェクトを追加", exact: true })
        .click(),
  ]) {
    await open();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await dialog.getByRole("heading").first().click();
    await expect(dialog).toBeVisible();
    const rect = await dialog.boundingBox();
    if (!rect) throw new Error("Dialog missing");
    await page.mouse.move(rect.x + rect.width / 2, rect.y + 30);
    await page.mouse.down();
    await page.mouse.move(4, 4);
    await page.mouse.up();
    await expect(dialog).toBeVisible();
    await page.mouse.click(4, 4);
    await expect(dialog).toHaveCount(0);
  }
  await page.goto("/?project=project-web&tab=chat");
  await page
    .locator("#message-message-welcome")
    .getByRole("button", { name: "メッセージを編集", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "メッセージを編集", exact: true }),
  ).toBeVisible();
  await page.mouse.click(4, 4);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.goto("/#invite=fixture-token");
  await expect(
    page.getByRole("dialog", { name: "プロジェクトへの招待", exact: true }),
  ).toBeVisible();
  await page.mouse.click(4, 4);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(new URL(page.url()).hash).toBe("");
});

test("phone touch closes the task and account dialogs from their backdrop", async ({
  browser,
}) => {
  const context = await browser.newContext({
    hasTouch: true,
    viewport: { width: 390, height: 844 },
  });
  try {
    const page = await context.newPage();
    await login(page, "/?project=project-web");
    await page
      .getByRole("button", { name: "タスクを追加", exact: true })
      .first()
      .click();
    await expect(
      page.getByRole("dialog", { name: "新しいタスク", exact: true }),
    ).toBeVisible();
    await page.touchscreen.tap(4, 4);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page
      .getByRole("button", { name: "メニューを開く", exact: true })
      .click();
    const dialog = await settings(page);
    await expect(
      dialog.getByLabel("表示する名前", { exact: true }),
    ).toBeVisible();
    expect(await dialog.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(
      true,
    );
    await page.screenshot({
      path: `${screenshots}/mobile-profile-settings.png`,
      animations: "disabled",
    });
    await page.touchscreen.tap(4, 4);
    await expect(dialog).toHaveCount(0);
  } finally {
    await context.close();
  }
});
