import { expect, test } from "@playwright/test";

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
