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

test("shows the attachment storage used by the host's projects", async ({
  page,
}) => {
  await login(page);
  const dialog = await openSettings(page);
  await expect(dialog.getByRole("group", { name: "添付の容量" })).toContainText(
    "/ 1GB 使用中（ホストのプロジェクトの合計）",
  );
});
