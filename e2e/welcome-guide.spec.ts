import { expect, type Page, test } from "@playwright/test";
import { openSettings } from "./settings-helper";

// demo-first (no project) and demo-invitee (one project) have not seen the
// welcome guide; scripts/seed-guides.sql marks every other demo account as
// seen. Closing it is recorded on the server, so each first-run test uses its
// own account once.
async function signIn(page: Page, user: string) {
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: user,
      url: test.info().project.use.baseURL ?? "http://127.0.0.1:8788",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
}
const guide = (page: Page) =>
  page.getByRole("dialog", { name: "はじめての方へ", exact: true });
const home = (page: Page) =>
  page.getByRole("heading", { name: "ワークスペース", exact: true });

test("a new account without projects pages through the guide and creates one", async ({
  page,
}) => {
  await signIn(page, "demo-first");
  await page.goto("/");
  const dialog = guide(page);
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("コトセトへようこそ");
  await expect(dialog).toContainText("1 / 4");
  await expect(dialog.getByRole("button", { name: "戻る" })).toHaveCount(0);
  for (let i = 0; i < 3; i++)
    await dialog.getByRole("button", { name: "次へ", exact: true }).click();
  await expect(dialog).toContainText("4 / 4");
  await expect(dialog).toContainText("チャットとメモ");
  await dialog.getByRole("button", { name: "戻る", exact: true }).click();
  await expect(dialog).toContainText("3 / 4");
  await dialog.getByRole("button", { name: "次へ", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "はじめる" })).toHaveCount(0);
  await dialog
    .getByRole("button", { name: "プロジェクトを作成", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("dialog", { name: "新しいプロジェクト", exact: true }),
  ).toBeVisible();
  // Closing is recorded: a reload does not bring it back.
  await page.reload();
  await expect(home(page)).toBeVisible();
  await page.waitForTimeout(1000);
  await expect(guide(page)).toHaveCount(0);
});

test("an invited account skips the guide and it stays closed", async ({
  page,
}) => {
  await signIn(page, "demo-invitee");
  await page.goto("/");
  const dialog = guide(page);
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "スキップ", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await page.reload();
  await expect(home(page)).toBeVisible();
  await page.waitForTimeout(1000);
  await expect(guide(page)).toHaveCount(0);
  // Reopened from the settings, the last card just starts.
  const settings = await openSettings(page);
  await settings
    .getByRole("button", { name: "はじめの説明をもう一度見る", exact: true })
    .click();
  const again = guide(page);
  await expect(again).toBeVisible();
  for (let i = 0; i < 3; i++)
    await again.getByRole("button", { name: "次へ", exact: true }).click();
  await again.getByRole("button", { name: "はじめる", exact: true }).click();
  await expect(again).toHaveCount(0);
});

test("an existing account sees no guide and finds help in the settings", async ({
  page,
}) => {
  await signIn(page, "demo-owner");
  await page.goto("/");
  await expect(home(page)).toBeVisible();
  await page.waitForTimeout(1000);
  await expect(guide(page)).toHaveCount(0);
  const settings = await openSettings(page);
  await expect(
    settings.getByRole("link", { name: "使い方ガイド", exact: true }),
  ).toHaveAttribute("href", "/help");
  await settings
    .getByRole("button", { name: "はじめの説明をもう一度見る", exact: true })
    .click();
  await expect(settings).toHaveCount(0);
  const dialog = guide(page);
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});

// Deep links that keep the guide closed are covered by the unit tests
// (tests/welcome-guide.test.ts); the help page's link opens it on request
// and then drops the parameter.
test("the help page's link reopens the guide", async ({ page }) => {
  await signIn(page, "demo-owner");
  await page.goto("/?guide=welcome");
  await expect(guide(page)).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
});

// Signing in with Google or Apple comes back to a plain "/": the help link's
// request still opens the guide after it.
// The local server always signs in a demo account, so the first visit stands
// in for the login screen by failing the workspace request.
test("the help link opens the guide after signing in", async ({ page }) => {
  await signIn(page, "demo-owner");
  await page.route("**/api/rpc/**", (route) => route.abort());
  await page.goto("/?guide=welcome");
  await expect(guide(page)).toHaveCount(0);
  await page.unroute("**/api/rpc/**");
  await page.goto("/");
  await expect(guide(page)).toBeVisible();
  await page.reload();
  await expect(home(page)).toBeVisible();
  await page.waitForTimeout(1000);
  await expect(guide(page)).toHaveCount(0);
});

// Dropping ?guide=welcome keeps what the page already removed from the URL
// (here an unknown project), instead of rebuilding it from the opening URL.
test("the help link does not bring back a removed project link", async ({
  page,
}) => {
  await signIn(page, "demo-owner");
  await page.goto("/?project=no-such-project&guide=welcome");
  await expect(guide(page)).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
});

// Keyboard users paging with Enter must land on the last card, not press its
// button: focus does not carry from 次へ onto はじめる / プロジェクトを作成.
test("paging with Enter stops on the last card", async ({ page }) => {
  await signIn(page, "demo-owner");
  await page.goto("/?guide=welcome");
  const dialog = guide(page);
  await dialog.getByRole("button", { name: "次へ", exact: true }).focus();
  for (let i = 0; i < 4; i++) await page.keyboard.press("Enter");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("4 / 4");
});

test("the help page opens without signing in", async ({ page }) => {
  await page.context().clearCookies();
  await page.goto("/help");
  await expect(
    page.getByRole("heading", { name: "コトセトの使い方", exact: true }),
  ).toBeVisible();
  const toc = page.getByRole("navigation", { name: "目次" });
  await expect(toc.getByRole("link")).toHaveCount(7);
  await toc.getByRole("link", { name: "よくある質問", exact: true }).click();
  await expect(page).toHaveURL(/\/help#faq$/);
  await page.getByText("招待リンクが使えません").click();
  await expect(page.getByText("有効期限（7日間）")).toBeVisible();
  await expect(
    page.getByRole("link", { name: "お問い合わせ", exact: true }),
  ).toHaveAttribute("href", "/support");
});

test("the guide fits a phone-width screen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page, "demo-owner");
  await page.goto("/?guide=welcome");
  const dialog = guide(page);
  await expect(dialog).toBeVisible();
  const box = await dialog.boundingBox();
  expect(box).not.toBeNull();
  expect((box?.x ?? -1) >= 0).toBe(true);
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(390);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});
