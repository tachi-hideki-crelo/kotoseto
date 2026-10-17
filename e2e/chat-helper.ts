import { expect, type Page } from "@playwright/test";

export async function openChatComposer(page: Page, thread = false) {
  const area = page.locator(thread ? ".chat-thread-panel" : ".chat-main");
  await area
    .getByRole("button", {
      name: thread ? "返信を送る" : /メッセージを送る/,
    })
    .click();
  const input = area.getByLabel(thread ? "スレッドへの返信" : "メッセージ", {
    exact: true,
  });
  await expect(input).toBeVisible();
  await expect(area.locator(".chat-composer-sheet")).toHaveCSS(
    "transform",
    "none",
  );
  return input;
}

export async function closeChatComposer(page: Page) {
  const sheet = page.locator(".chat-composer-sheet");
  await sheet.getByRole("button", { name: "閉じる", exact: true }).click();
  await expect(sheet).toHaveCount(0);
}
