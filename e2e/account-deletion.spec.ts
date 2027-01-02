import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { expect, type Page, test } from "@playwright/test";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import { accountDeletionBillingNote } from "../packages/shared/src/account-deletion";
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
async function project(name: string, shared: boolean) {
  const result = await client("demo-leaver").projects.create({
    workspaceId: "workspace-main",
    name,
    color: "#6686b0",
    operationId: crypto.randomUUID(),
  });
  if (shared) {
    const invitation = await client("demo-leaver").invitations.create({
      projectId: result.id,
      email: "member@example.test",
      operationId: crypto.randomUUID(),
    });
    await client("demo-member").invitations.accept({
      token: new URL(invitation.url).hash.slice("#invite=".length),
      operationId: crypto.randomUUID(),
    });
  }
  return result.id;
}
async function login(page: Page, user: string) {
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: user,
      url: test.info().project.use.baseURL,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.goto("/");
  await expect(page.locator(".content-tabs")).toBeVisible();
}

test("the info page is readable without logging in and links to the deletion screen", async ({
  page,
}) => {
  await page.goto("/account-deletion");
  await expect(
    page.getByRole("heading", { name: "アカウントの削除（退会）", level: 1 }),
  ).toBeVisible();
  await expect(page.getByText("約35日")).toBeVisible();
  await expect(page.getByText("Google カレンダー").first()).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "プラスを契約している場合", level: 2 }),
  ).toBeVisible();
  await expect(page.locator(".info-card")).toContainText(
    `ウェブ版で購入したプラスは、${accountDeletionBillingNote("web")}`,
  );
  // Not until the apps sell Plus.
  for (const store of ["app_store", "play_store"] as const)
    await expect(page.locator(".info-card")).not.toContainText(
      accountDeletionBillingNote(store),
    );
  await expect(
    page.getByText(
      /RevenueCat に、利用者 ID.*退会から約1日後に、RevenueCat に削除を依頼します。実際に消えるまで、さらに時間がかかることがあります.*メールアドレスを含みます/,
    ),
  ).toBeVisible();
  await expect(page.locator(".login-screen")).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "ログインして退会する", exact: true }),
  ).toHaveAttribute("href", "/?settings=account-deletion");
});

test("someone who bought Plus on the Web reads what leaving does to it", async ({
  page,
}) => {
  await page.route("**/api/rpc/account/prepareDeletion", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.json.billing = "web";
    await route.fulfill({ response, json: body });
  });
  await login(page, "demo-leaver");
  await page.goto("/?settings=account-deletion");
  const dialog = page.getByRole("dialog", { name: "退会", exact: true });
  await dialog.getByRole("button", { name: "次へ", exact: true }).click();
  const section = dialog.locator("section").filter({
    has: page.getByRole("heading", { name: "プラスの契約", exact: true }),
  });
  await expect(section).toContainText(accountDeletionBillingNote("web"));
});

test("a network failure keeps the dialog open and a changed membership sends it back to step 1", async ({
  page,
}) => {
  const name = `退会 競合 ${crypto.randomUUID().slice(0, 6)}`;
  const id = await project(name, false);
  try {
    await login(page, "demo-leaver");
    await page.goto("/?settings=account-deletion");
    const dialog = page.getByRole("dialog", { name: "退会", exact: true });
    await expect(dialog).toContainText(`${name}（削除されます）`);
    await dialog.getByRole("button", { name: "次へ", exact: true }).click();
    await dialog.getByRole("button", { name: "次へ", exact: true }).click();
    await dialog.getByRole("textbox").fill("退会する");
    const confirm = dialog.getByRole("button", {
      name: "退会する",
      exact: true,
    });

    await page.route("**/api/rpc/account/delete", (route) => route.abort());
    await confirm.click();
    await expect(dialog.getByRole("alert")).toContainText(
      "通信を確認して、もう一度お試しください。ログイン画面に戻った場合は、退会は完了しています",
    );
    await expect(confirm).toBeEnabled();
    await page.unroute("**/api/rpc/account/delete");

    // Someone joins after the plan was prepared: nothing may be deleted.
    const invitation = await client("demo-leaver").invitations.create({
      projectId: id,
      email: "member@example.test",
      operationId: crypto.randomUUID(),
    });
    await client("demo-member").invitations.accept({
      token: new URL(invitation.url).hash.slice("#invite=".length),
      operationId: crypto.randomUUID(),
    });
    await confirm.click();
    await expect(dialog.getByRole("alert")).toContainText(
      "プロジェクトのメンバーが変わりました。退会の画面を開き直してください",
    );
    await expect(
      dialog.getByLabel(`${name}の扱い`, { exact: true }),
    ).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "次へ", exact: true }),
    ).toBeDisabled();
    expect(
      (await client("demo-leaver").snapshot()).projects.some(
        (p) => p.id === id,
      ),
    ).toBe(true);
  } finally {
    await client("demo-leaver").projects.delete({
      id,
      operationId: crypto.randomUUID(),
    });
  }
});

test("a deletion refused for want of a session returns to the login screen", async ({
  page,
}) => {
  const name = `退会 ログイン切れ ${crypto.randomUUID().slice(0, 6)}`;
  const id = await project(name, false);
  try {
    await login(page, "demo-leaver");
    await page.goto("/?settings=account-deletion");
    const dialog = page.getByRole("dialog", { name: "退会", exact: true });
    await expect(dialog).toContainText(`${name}（削除されます）`);
    await dialog.getByRole("button", { name: "次へ", exact: true }).click();
    await dialog.getByRole("button", { name: "次へ", exact: true }).click();
    await dialog.getByRole("textbox").fill("退会する");
    // As after a deletion whose reply was lost: the session is gone. The dev
    // server treats a request without its cookie as demo-owner, so answer
    // with the 401 the server sends then.
    await page.route("**/api/rpc/account/delete", async (route) => {
      await page.context().clearCookies();
      await route.fulfill({
        status: 401,
        contentType: "application/json",
        body: JSON.stringify({
          json: {
            defined: false,
            code: "UNAUTHORIZED",
            status: 401,
            message: "Unauthorized",
          },
        }),
      });
    });
    await dialog.getByRole("button", { name: "退会する", exact: true }).click();
    await expect(page.locator(".login-screen")).toBeVisible();
    await expect(page).toHaveURL(/\/$/);
    // This request never reached the account, so nothing was deleted.
    expect(
      (await client("demo-leaver").snapshot()).projects.some(
        (p) => p.id === id,
      ),
    ).toBe(true);
  } finally {
    await client("demo-leaver").projects.delete({
      id,
      operationId: crypto.randomUUID(),
    });
  }
});

test("an account is deleted after choosing what happens to each shared project", async ({
  page,
}) => {
  const suffix = crypto.randomUUID().slice(0, 6);
  const solo = `退会 自分だけ ${suffix}`;
  const handed = `退会 譲る ${suffix}`;
  const removed = `退会 削除 ${suffix}`;
  const soloId = await project(solo, false);
  const handedId = await project(handed, true);
  const removedId = await project(removed, true);
  await login(page, "demo-leaver");
  const recent = () =>
    page.evaluate(() =>
      localStorage.getItem("kotoseto.recent-emojis.demo-leaver"),
    );
  await page.evaluate(() =>
    localStorage.setItem("kotoseto.recent-emojis.demo-leaver", '["🎨"]'),
  );

  const settings = await openSettings(page);
  await settings.getByRole("button", { name: "退会", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "退会", exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(solo);
  await expect(dialog).toContainText("削除されます");
  const next = dialog.getByRole("button", { name: "次へ", exact: true });
  await expect(next).toBeDisabled();
  await dialog
    .getByLabel(`${handed}の扱い`, { exact: true })
    .selectOption({ label: "佐藤 美咲に譲る" });
  await expect(next).toBeDisabled();
  await dialog
    .getByLabel(`${removed}の扱い`, { exact: true })
    .selectOption({ label: "削除する" });
  await expect(next).toBeEnabled();
  await next.click();

  await expect(dialog).toContainText("消えるもの");
  await expect(dialog).toContainText("購入の状態");
  await expect(dialog).toContainText("残るもの");
  await expect(dialog).toContainText("退会したユーザー");
  await expect(dialog).toContainText("Google カレンダー");
  await expect(dialog).toContainText("専用カレンダー");
  await expect(dialog).toContainText("約35日");
  await expect(dialog).not.toContainText("プラス");
  await dialog.getByRole("button", { name: "次へ", exact: true }).click();

  const confirm = dialog.getByRole("button", { name: "退会する", exact: true });
  await expect(confirm).toBeDisabled();
  const input = dialog.getByRole("textbox");
  await input.fill("退会");
  await expect(confirm).toBeDisabled();
  await input.fill("退会する");
  await expect(confirm).toBeEnabled();
  await confirm.click();

  await expect(page.locator(".login-screen")).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  expect(await recent()).toBeNull();
  await expect(client("demo-leaver").snapshot()).rejects.toMatchObject({
    code: "UNAUTHORIZED",
  });

  const snapshot = await client("demo-member").snapshot();
  const handedProject = snapshot.projects.find((p) => p.id === handedId);
  expect(handedProject?.hostId).toBe("demo-member");
  expect(snapshot.projects.some((p) => p.id === removedId)).toBe(false);
  expect(snapshot.projects.some((p) => p.id === soloId)).toBe(false);
  await client("demo-member").projects.delete({
    id: handedId,
    operationId: crypto.randomUUID(),
  });
});

test("the info page link survives login screen, Google sign-in callback and a dev sign-in", async ({
  page,
}) => {
  // The E2E server has no Google credentials; pretend they exist and stop the
  // sign-in request so nothing leaves the machine.
  await page.route("**/api/config", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), googleReady: true },
    });
  });
  // Without a cookie the local server signs in as the default demo user.
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: "logged-out",
      url: test.info().project.use.baseURL,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.goto("/account-deletion");
  await page
    .getByRole("link", { name: "ログインして退会する", exact: true })
    .click();
  await expect(page).toHaveURL(/\/\?settings=account-deletion$/);
  await expect(page.locator(".login-screen")).toBeVisible();
  const request = page.waitForRequest("**/api/auth/sign-in/social");
  await page.route("**/api/auth/sign-in/social", (route) => route.abort());
  await page.getByRole("button", { name: /Google/ }).click();
  const body = (await request).postDataJSON();
  expect(body.provider).toBe("google");
  expect(body.callbackURL).toMatch(/\/\?settings=account-deletion$/);
  // A refused sign-in still comes back to the login screen, not the deletion screen.
  expect(body.errorCallbackURL).toBe(`${new URL(page.url()).origin}/`);

  // After signing in the same URL opens the deletion screen.
  await login(page, "demo-newcomer");
  await page.goto("/?settings=account-deletion");
  const dialog = page.getByRole("dialog", { name: "退会", exact: true });
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
  await dialog.getByRole("button", { name: "キャンセル", exact: true }).click();
  await expect(dialog).toHaveCount(0);
});

test("the service owner only sees why the account cannot be deleted", async ({
  page,
}) => {
  await login(page, "demo-owner");
  await page.goto("/?settings=account-deletion");
  const dialog = page.getByRole("dialog", { name: "退会", exact: true });
  await expect(dialog).toContainText(
    "このアカウントはサービスの管理者のため、退会できません",
  );
  await expect(
    dialog.getByRole("button", { name: "次へ", exact: true }),
  ).toHaveCount(0);
  await expect(dialog.getByRole("textbox")).toHaveCount(0);
});
