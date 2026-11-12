import { expect, test } from "@playwright/test";
import { ACCOUNT_SUSPENDED_CODE, SUSPENDED_MESSAGE } from "@taskroom/shared";

test.beforeEach(async ({ page, baseURL }) => {
  // Without the dev cookie the local server signs in as demo-owner.
  await page
    .context()
    .addCookies([
      { name: "taskroom_dev", value: "logged-out", url: baseURL as string },
    ]);
});

test("privacy policy and terms open without signing in", async ({ page }) => {
  for (const [path, heading] of [
    ["/privacy", "プライバシーポリシー"],
    ["/terms", "利用規約"],
  ] as const) {
    await page.goto(path);
    await expect(
      page.getByRole("heading", { level: 1, name: heading }),
    ).toBeVisible();
    await expect(page).toHaveTitle(`${heading} — コトセト`);
    await expect(
      page.getByRole("link", { name: "コトセトに戻る" }),
    ).toHaveAttribute("href", "/");
  }
  await page
    .getByRole("navigation", { name: "規約とポリシー" })
    .getByRole("link", { name: "プライバシーポリシー" })
    .click();
  await expect(page).toHaveURL(/\/privacy$/);
});

test("the terms link to the contact desk in the privacy policy", async ({
  page,
}) => {
  await page.goto("/terms");
  await page
    .getByRole("link", { name: "プライバシーポリシーのお問い合わせ窓口" })
    .click();
  await expect(page).toHaveURL(/\/privacy#contact$/);
  await expect(
    page.getByRole("heading", { name: "10. お問い合わせ窓口" }),
  ).toBeInViewport();
});

test("the deletion clauses point to the deletion page and the retention section", async ({
  page,
}) => {
  await page.goto("/terms");
  await page
    .getByRole("link", { name: "プライバシーポリシーの「8. 保存期間と削除」" })
    .click();
  await expect(page).toHaveURL(/\/privacy#retention$/);
  await expect(
    page.getByRole("heading", { name: "8. 保存期間と削除" }),
  ).toBeInViewport();
  await page
    .getByRole("link", { name: "アカウントの削除（退会）", exact: true })
    .click();
  await expect(page).toHaveURL(/\/account-deletion$/);
  await expect(
    page.getByRole("heading", { level: 1, name: "アカウントの削除（退会）" }),
  ).toBeVisible();
});

test("the login screen opens the terms and the privacy policy in a new tab", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: /Googleで/ })).toBeVisible();
  for (const name of ["利用規約", "プライバシーポリシー"]) {
    // A new tab keeps what the visitor has typed on the login screen.
    const [tab] = await Promise.all([
      page.waitForEvent("popup"),
      page.getByRole("link", { name, exact: true }).click(),
    ]);
    await expect(tab.getByRole("heading", { level: 1, name })).toBeVisible();
    await tab.close();
  }
  await expect(page.getByRole("button", { name: /Googleで/ })).toBeVisible();
});

test("terms forbid abuse and aim to review reports within a day", async ({
  page,
}) => {
  await page.goto("/terms");
  await expect(
    page.getByRole("heading", { name: "第4条（通報とブロック）" }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "通報をできるだけ早く（目安として24時間以内に）確認し、必要に応じて",
    ),
  ).toBeVisible();
  for (const abuse of [
    "嫌がらせ・いじめ",
    "差別",
    "性的・暴力的な内容",
    "なりすまし",
  ]) {
    await expect(
      page.getByRole("listitem").filter({ hasText: abuse }).first(),
    ).toBeVisible();
  }
  await expect(page.getByText("2026年11月2日改定")).toBeVisible();
});

test("the privacy policy covers reports and blocks and their retention", async ({
  page,
}) => {
  await page.goto("/privacy");
  await expect(
    page.getByRole("heading", { name: "通報とブロック" }),
  ).toBeVisible();
  await expect(
    page.getByText("通報は、対応を終えてから1年で削除します。"),
  ).toBeVisible();
  await expect(
    page.getByText("ブロックの記録は、解除か退会で削除します。"),
  ).toBeVisible();
});

test("the privacy policy covers Sign in with Apple and its revision date", async ({
  page,
}) => {
  await page.goto("/privacy");
  await expect(
    page.getByText("Apple でサインインした場合は、Apple"),
  ).toBeVisible();
  await expect(
    page.getByText("Apple Inc.（米国）：Sign in with Apple"),
  ).toBeVisible();
  await expect(
    page.getByText(
      "Google と Apple から受け取るアクセス用と更新用のトークンは暗号化して保存します",
    ),
  ).toBeVisible();
  await expect(page.getByText("2026年11月10日改定")).toBeVisible();
});

test("the login screen states the consent with both links", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByText("登録すると、")).toContainText(
    "登録すると、利用規約とプライバシーポリシーに同意したことになります。",
  );
});

test("a suspended Google sign-in comes back with the suspension text", async ({
  page,
}) => {
  await page.goto("/?error=ACCOUNT_SUSPENDED&error_description=偽の文");
  await expect(page.getByRole("alert")).toHaveText(SUSPENDED_MESSAGE);
  await expect(page.getByText("偽の文")).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
});

test("a failed Google or Apple sign-in comes back with a provider-neutral text", async ({
  page,
}) => {
  await page.goto("/?error=user_cancelled_authorize&error_description=偽の文");
  await expect(page.getByRole("alert")).toHaveText(
    "ログインできませんでした。もう一度お試しください。",
  );
  await expect(page.getByText("偽の文")).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
});

test("the Google button asks to come back to the login screen when it fails", async ({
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
  await page.goto("/");
  const request = page.waitForRequest("**/api/auth/sign-in/social");
  await page.route("**/api/auth/sign-in/social", (route) => route.abort());
  await page.getByRole("button", { name: /Google/ }).click();
  const body = (await request).postDataJSON();
  const origin = new URL(page.url()).origin;
  // Better Auth sends a refused sign-in to errorCallbackURL with ?error=<code>.
  expect(body.errorCallbackURL).toBe(`${origin}/`);
  expect(body.callbackURL).toBe(`${origin}/`);
});

test("a suspended password sign-in shows the server's text", async ({
  page,
}) => {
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
  await page.route("**/api/auth/sign-in/email", (route) =>
    route.fulfill({
      status: 403,
      json: { code: ACCOUNT_SUSPENDED_CODE, message: SUSPENDED_MESSAGE },
    }),
  );
  await page.goto("/");
  await page.getByLabel("メールアドレス").fill("suspended@example.test");
  await page.locator("#auth-password").fill("test-only-password-42");
  await page.getByRole("button", { name: "メールアドレスでログイン" }).click();
  await expect(page.getByRole("alert")).toHaveText(SUSPENDED_MESSAGE);
});
