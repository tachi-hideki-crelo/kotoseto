import { expect, type Locator, type Page, test } from "@playwright/test";
import { openChatComposer } from "./chat-helper";
import { openSettings } from "./settings-helper";

const screenshots = "output/chat-ui/2026-10-10";

async function openChat(page: Page, user = "demo-owner") {
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: user,
      url: test.info().project.use.baseURL ?? "http://127.0.0.1:8788",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.goto("/?project=project-web");
  await expect(
    page.getByRole("heading", { name: "Webサイト制作", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: /^チャット/ }).click();
  await expect(
    page.getByRole("button", { name: "メッセージを送る", exact: true }),
  ).toBeVisible();
}

async function setTheme(page: Page, value: "light" | "dark") {
  if (await page.getByRole("button", { name: "メニューを開く" }).isVisible())
    await page.getByRole("button", { name: "メニューを開く" }).click();
  await openSettings(page, "theme");
  const select = page.getByLabel("表示テーマ", { exact: true });
  await select.selectOption(value);
  await expect(select).toHaveValue(value);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "閉じる", exact: true })
    .click();
  if (value === "dark") await expect(page.locator("html")).toHaveClass(/dark/);
  else await expect(page.locator("html")).not.toHaveClass(/dark/);
  const closeMenu = page.locator(".sidebar-close");
  if (await closeMenu.isVisible()) await closeMenu.click();
  await expect(page.locator(".sidebar")).not.toHaveClass(/sidebar-open/);
}

async function bubbleBounds(message: Locator) {
  return message.evaluate((article) => {
    const content = article.querySelector<HTMLElement>(".message-content");
    if (!content) throw new Error("The message bubble is missing");
    const row = article.getBoundingClientRect();
    const bubble = content.getBoundingClientRect();
    return {
      leftGap: bubble.left - row.left,
      rightGap: row.right - bubble.right,
      color: getComputedStyle(content).backgroundColor,
    };
  });
}

async function alignment(own: Locator, other: Locator) {
  await expect(own).toHaveClass(/chat-message-own/);
  await expect(other).toHaveClass(/chat-message-other/);
  await expect(own.locator(":scope > .avatar")).toHaveCount(1);
  await expect(other.locator(":scope > .avatar")).toHaveCount(1);
  await expect(own.locator(".message-meta")).toContainText("自分");
  const ownBounds = await bubbleBounds(own);
  const otherBounds = await bubbleBounds(other);
  expect(Math.abs(ownBounds.rightGap)).toBeLessThan(2);
  expect(ownBounds.leftGap).toBeGreaterThan(20);
  expect(otherBounds.leftGap).toBeGreaterThanOrEqual(34);
  expect(otherBounds.leftGap).toBeLessThanOrEqual(48);
  expect(Math.abs(otherBounds.rightGap)).toBeLessThan(2);
  expect(ownBounds.leftGap).toBeCloseTo(otherBounds.leftGap, 0);
  expect(ownBounds.color).toBe(otherBounds.color);
}

async function noOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(
    await page
      .locator(".chat-messages")
      .evaluate((element) => element.scrollWidth <= element.clientWidth),
  ).toBe(true);
}

for (const user of ["demo-owner", "demo-member"]) {
  test(`thread messages keep a shared reading order and account permissions for ${user}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 1040 });
    await openChat(page, user);
    const own = page.locator(
      user === "demo-owner"
        ? "#message-message-welcome"
        : "#message-message-proposal",
    );
    const other = page.locator(
      user === "demo-owner"
        ? "#message-message-proposal"
        : "#message-message-welcome",
    );
    await setTheme(page, "light");
    for (const width of [1440, 768, 390, 360]) {
      await page.setViewportSize({ width, height: 1040 });
      await alignment(own, other);
      await noOverflow(page);
      if (user === "demo-owner" && (width === 1440 || width === 390))
        await page.screenshot({
          path: `${screenshots}/${width === 1440 ? "desktop" : "mobile"}-light.png`,
          fullPage: true,
          animations: "disabled",
        });
    }
    for (const name of ["メッセージを編集", "メッセージを削除"]) {
      await expect(own.getByRole("button", { name, exact: true })).toHaveCount(
        1,
      );
      await expect(
        other.getByRole("button", { name, exact: true }),
      ).toHaveCount(0);
    }

    await page
      .getByRole("button", { name: "チャットを検索", exact: true })
      .click();
    for (const [query, result] of [
      ["新しいサイト", page.locator("#message-message-welcome")],
      ["お問い合わせページ", page.locator("#message-message-proposal")],
    ] as const) {
      await page
        .getByLabel("チャットの本文を検索", { exact: true })
        .fill(query);
      await page.getByRole("button", { name: "検索", exact: true }).click();
      await expect(page.locator(".chat-search-summary")).toContainText(
        "結果 1件",
      );
      await expect(page.locator(".chat-message")).toHaveCount(1);
      const isOwn =
        (query === "新しいサイト" && user === "demo-owner") ||
        (query === "お問い合わせページ" && user === "demo-member");
      await expect(result).toHaveClass(
        isOwn ? /chat-message-own/ : /chat-message-other/,
      );
      const bounds = await bubbleBounds(result);
      expect(isOwn ? Math.abs(bounds.rightGap) < 2 : bounds.leftGap <= 48).toBe(
        true,
      );
      await page
        .getByRole("button", { name: "会話に戻る", exact: true })
        .click();
    }

    await expect(page.locator(".load-older")).toHaveCount(0);
    await alignment(own, other);
    await setTheme(page, "dark");
    for (const width of [1440, 360]) {
      await page.setViewportSize({ width, height: 1040 });
      await alignment(own, other);
      await noOverflow(page);
      if (user === "demo-owner")
        await page.screenshot({
          path: `${screenshots}/${width === 1440 ? "desktop" : "mobile"}-dark.png`,
          fullPage: true,
          animations: "disabled",
        });
    }
    await setTheme(page, "light");
  });
}

test("a newly sent message, long link and attachment fit a phone and keep their thread layout after editing", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 900 });
  await openChat(page);
  await openChatComposer(page);
  const body = `表示確認 ${Date.now()}\nスマートフォンでも長いメッセージを最後まで読めます。\nhttps://example.com/${"long-path".repeat(15)}`;
  await page.getByLabel("メッセージ", { exact: true }).fill(body);
  await page.locator('.composer input[type="file"]').setInputFiles({
    name: `打ち合わせの共有資料-${"確認用".repeat(12)}.pdf`,
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.7\nLocal UI test"),
  });
  await expect(page.locator(".composer .file-chip")).toHaveCount(1);
  await page.getByRole("button", { name: "送信", exact: true }).click();
  const message = page.locator(".chat-message").filter({ hasText: body });
  await expect(message).toHaveCount(1);
  await expect(message).toHaveClass(/chat-message-own/);
  await expect(message.getByRole("link")).toHaveCount(2);
  await expect(page.getByLabel("メッセージ", { exact: true })).toHaveCount(0);
  await message.scrollIntoViewIfNeeded();
  await noOverflow(page);
  const bounds = await bubbleBounds(message);
  expect(Math.abs(bounds.rightGap)).toBeLessThan(2);
  await expect(
    message.getByRole("link", { name: /^https:\/\/example\.com/ }),
  ).toHaveAttribute("rel", /noopener/);
  await page.screenshot({
    path: `${screenshots}/mobile-long-message.png`,
    fullPage: true,
  });
  const id = await message.getAttribute("id");
  expect(id).toBeTruthy();
  await message
    .getByRole("button", { name: "メッセージを編集", exact: true })
    .click();
  const edited = `${body}\n追記した内容も右側に表示されます。`;
  await page.getByLabel("メッセージの内容", { exact: true }).fill(edited);
  await page.getByRole("button", { name: "変更を保存", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const saved = page.locator(`#${id}`);
  await expect(saved.locator(".message-body")).toHaveText(edited);
  await expect(saved.locator(".message-meta")).toContainText("編集済み");
  await expect(saved).toHaveClass(/chat-message-own/);
  await page.reload();
  await page.getByRole("button", { name: /^チャット/ }).click();
  await expect(saved.locator(".message-body")).toHaveText(edited);
  expect(Math.abs((await bubbleBounds(saved)).rightGap)).toBeLessThan(2);
  await noOverflow(page);
});
