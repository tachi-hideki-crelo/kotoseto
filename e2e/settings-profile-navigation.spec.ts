import { expect, type Page, test } from "@playwright/test";
import { openSettings } from "./settings-helper";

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
  await page.goto("/?project=project-web");
  await expect(page.locator(".content-tabs")).toBeVisible();
}

test("header and sidebar open the settings menu; profile is a separate dialog", async ({
  page,
}) => {
  // The install row depends on the browser; web-install.spec.ts covers it.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "install", { value: undefined });
  });
  await login(page);
  await expect(
    page.getByRole("button", { name: "設定とアカウント", exact: true }),
  ).toHaveCount(0);
  let dialog = await openSettings(page);
  const settings = [
    "プロフィール",
    "ブロック中のユーザー",
    "退会",
    "ともだちリスト",
    "表示テーマ",
    "完了したタスクの表示",
    "定期タスクの管理",
    "はじめの説明をもう一度見る",
    "Googleカレンダー連携",
  ];
  for (const label of settings)
    await expect(
      dialog.getByRole("button", { name: label, exact: true }),
    ).toBeVisible();
  // 使い方ガイド is a link to /help, not a button.
  await expect(
    dialog.getByRole("link", { name: "使い方ガイド", exact: true }),
  ).toBeVisible();
  // Two extra icons: the non-clickable attachment storage row and the link.
  await expect(dialog.locator(".settings-menu-icon svg")).toHaveCount(
    settings.length + 2,
  );
  await expect(
    dialog.getByText("名前・アイコンの変更とログアウト", { exact: true }),
  ).toBeVisible();
  await expect(dialog.getByLabel("表示する名前", { exact: true })).toHaveCount(
    0,
  );
  await expect(
    dialog.getByRole("button", { name: "ログアウト", exact: true }),
  ).toHaveCount(0);
  await dialog
    .getByRole("button", { name: "プロフィール", exact: true })
    .click();
  const profile = page.getByRole("dialog", {
    name: "プロフィール",
    exact: true,
  });
  await expect(
    profile.getByLabel("表示する名前", { exact: true }),
  ).toBeVisible();
  await expect(
    profile.getByRole("button", { name: "ログアウト", exact: true }),
  ).toBeVisible();
  await expect(
    profile.getByRole("button", { name: /Googleの.*に戻す/ }),
  ).toHaveCount(0);
  await profile
    .getByRole("button", { name: "設定に戻る", exact: true })
    .click();
  await expect(profile).toHaveCount(0);
  dialog = page.getByRole("dialog", { name: "設定", exact: true });
  await expect(
    dialog.getByRole("button", { name: "表示テーマ", exact: true }),
  ).toBeVisible();
  await page.mouse.click(4, 4);
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: "設定", exact: true }).click();
  await expect(dialog).toBeVisible();
});

test("recurring task management returns to the settings menu", async ({
  page,
}) => {
  await login(page);
  const settings = await openSettings(page);
  await settings
    .getByRole("button", { name: "定期タスクの管理", exact: true })
    .click();
  const recurring = page.getByRole("dialog", {
    name: "定期タスクの管理",
    exact: true,
  });
  await expect(recurring).toBeVisible();
  await expect(settings).toHaveCount(0);
  await recurring
    .getByRole("button", { name: "設定に戻る", exact: true })
    .click();
  await expect(recurring).toHaveCount(0);
  const reopened = page.getByRole("dialog", { name: "設定", exact: true });
  await expect(reopened).toBeVisible();
  await reopened
    .getByRole("button", { name: "表示テーマ", exact: true })
    .click();
  await expect(
    reopened.getByLabel("表示テーマ", { exact: true }),
  ).toBeVisible();
});

test("both account icons open the signed-in profile without the settings form", async ({
  page,
}) => {
  await login(page);
  for (const entry of ["自分のプロフィールを開く", "プロフィールを開く"]) {
    await page.getByRole("button", { name: entry, exact: true }).click();
    const profile = page.getByRole("dialog", {
      name: "プロフィール",
      exact: true,
    });
    await expect(
      profile.getByLabel("表示する名前", { exact: true }),
    ).toHaveValue("立 秀樹");
    await expect(
      profile.getByText("owner@example.test", { exact: true }),
    ).toBeVisible();
    await expect(profile.getByLabel("表示テーマ", { exact: true })).toHaveCount(
      0,
    );
    await page.mouse.click(4, 4);
    await expect(profile).toHaveCount(0);
  }
});

test("logging out from the profile ends the local session", async ({
  page,
}) => {
  await login(page);
  await page
    .getByRole("button", { name: "プロフィールを開く", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "プロフィール", exact: true })
    .getByRole("button", { name: "ログアウト", exact: true })
    .click();
  await expect(page.locator(".sidebar")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect
    .poll(
      async () =>
        (await page.context().cookies()).find(
          (cookie) => cookie.name === "taskroom_dev",
        )?.value,
    )
    .toBe("logged-out");
  await expect(page.getByRole("button", { name: /Googleで/ })).toBeVisible();
});
