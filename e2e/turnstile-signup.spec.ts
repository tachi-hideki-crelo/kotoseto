import { expect, test } from "@playwright/test";

// The local server has no Turnstile keys or mail settings, so the browser gets
// a config that turns both on, a stand-in for Cloudflare's script, and a
// recorded sign-up request. The server's check is covered by
// tests/turnstile-signup.test.ts.
test("sign-up waits for Turnstile and sends a fresh token on each try", async ({
  page,
  baseURL,
}) => {
  await page
    .context()
    .addCookies([
      { name: "taskroom_dev", value: "logged-out", url: baseURL as string },
    ]);
  await page.route("**/api/config", (route) =>
    route.fulfill({
      json: {
        local: true,
        googleReady: false,
        emailReady: true,
        turnstileSiteKey: "test-site-key",
      },
    }),
  );
  await page.route("https://challenges.cloudflare.com/**", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: `
        let issued = 0;
        window.turnstile = {
          render(element, options) {
            window.solveTurnstile = () => options.callback("token-" + ++issued);
            window.turnstileOptions = { sitekey: options.sitekey, action: options.action };
            return "widget-" + issued;
          },
          remove() {},
        };`,
    }),
  );
  const tokens: (string | null)[] = [];
  await page.route("**/api/auth/sign-up/email", (route) => {
    tokens.push(route.request().headers()["x-turnstile-token"] ?? null);
    return route.fulfill({
      status: 403,
      json: {
        message:
          "ロボットではないことの確認が切れたか、通りませんでした。もう一度確認してから登録してください。",
      },
    });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "新規登録" }).click();
  await page.getByLabel("名前").fill("確認テスト");
  await page.getByLabel("メールアドレス").fill("turnstile@example.test");
  await page.locator("#auth-password").fill("test-only-password-42");
  const submit = page.getByRole("button", { name: "登録して確認メールを送信" });
  await expect(submit).toBeDisabled();
  await expect(
    page.getByText("ロボットではないことの確認が済むと登録できます。", {
      exact: false,
    }),
  ).toBeVisible();
  expect(await page.evaluate(() => window.turnstileOptions)).toEqual({
    sitekey: "test-site-key",
    action: "signup",
  });

  await page.evaluate(() => window.solveTurnstile());
  // A form error before sending keeps the unspent token.
  await page.getByLabel("名前").fill(" ");
  await submit.click();
  await expect(page.getByText("名前を入力してください。")).toBeVisible();
  await expect(submit).toBeEnabled();
  await page.getByLabel("名前").fill("確認テスト");
  await submit.click();
  await expect(
    page.getByText("ロボットではないことの確認が切れたか"),
  ).toBeVisible();
  // The used token is dropped: the button waits for a new challenge.
  await expect(submit).toBeDisabled();
  await page.evaluate(() => window.solveTurnstile());
  await page.locator("#auth-password").fill("test-only-password-42");
  await submit.click();
  await expect.poll(() => tokens).toEqual(["token-1", "token-2"]);
});

test("sign-up says so when the Turnstile script cannot load", async ({
  page,
  baseURL,
}) => {
  await page
    .context()
    .addCookies([
      { name: "taskroom_dev", value: "logged-out", url: baseURL as string },
    ]);
  await page.route("**/api/config", (route) =>
    route.fulfill({
      json: {
        local: true,
        googleReady: false,
        emailReady: true,
        turnstileSiteKey: "test-site-key",
      },
    }),
  );
  await page.route("https://challenges.cloudflare.com/**", (route) =>
    route.abort(),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "新規登録" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "ロボットではないことの確認を読み込めませんでした。",
  );
  await expect(
    page.getByRole("button", { name: "登録して確認メールを送信" }),
  ).toBeDisabled();
});

declare global {
  interface Window {
    solveTurnstile: () => void;
    turnstileOptions: { sitekey: string; action: string };
  }
}
