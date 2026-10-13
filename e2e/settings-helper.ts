import { expect, type Locator, type Page } from "@playwright/test";

export async function openSettings(
  page: Page,
  section?: "theme" | "completed",
) {
  const sidebarOpen = await page.locator(".sidebar.sidebar-open").count();
  await page
    .getByRole("button", {
      name: sidebarOpen ? "設定" : "設定を開く",
      exact: true,
    })
    .click();
  const dialog = page.getByRole("dialog", { name: "設定", exact: true });
  await expect(dialog).toBeVisible();
  if (section) await settingsSection(dialog, section);
  return dialog;
}
export async function settingsSection(
  dialog: Locator,
  section: "theme" | "completed",
) {
  const label = section === "theme" ? "表示テーマ" : "完了したタスクの表示";
  if (await dialog.getByRole("combobox", { name: label, exact: true }).count())
    return;
  const back = dialog.getByRole("button", { name: "設定に戻る", exact: true });
  if (await back.count()) await back.click();
  await dialog
    .getByRole("button", {
      name: section === "theme" ? /^表示テーマ/ : /^完了したタスクの表示/,
    })
    .click();
}
