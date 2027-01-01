import { expect, type Page, test } from "@playwright/test";
import { openSettings } from "./settings-helper";

const ROW = "パソコンにアプリとして入れる";

// Stands in for the browser's own dialog, which a page cannot operate. Each
// call waits until the test ends it with `finish`.
async function openWithInstall(page: Page, supported = true) {
  await page.addInitScript((supported) => {
    const calls: ((error?: string) => void)[] = [];
    Object.assign(window, { installCalls: calls });
    Object.defineProperty(navigator, "install", {
      value: supported
        ? () =>
            new Promise((resolve, reject) => {
              calls.push((error) =>
                error ? reject(new DOMException("", error)) : resolve({}),
              );
            })
        : undefined,
    });
  }, supported);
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
  return openSettings(page);
}
type InstallWindow = Window & { installCalls: ((error?: string) => void)[] };
const calls = (page: Page) =>
  page.evaluate(() => (window as unknown as InstallWindow).installCalls.length);
const finish = (page: Page, error?: string) =>
  page.evaluate(
    (error) =>
      (window as unknown as InstallWindow).installCalls.at(-1)?.(error),
    error,
  );

test("the settings install the app and explain a failure", async ({ page }) => {
  const dialog = await openWithInstall(page);
  const row = dialog.getByRole("button", { name: ROW, exact: true });
  const alert = dialog.getByRole("alert");
  const installed = dialog.getByText("アプリとして使えるようになりました");

  // A second click while the browser's dialog is open does not call again.
  await row.click();
  await row.click();
  expect(await calls(page)).toBe(1);
  // Cancelling says nothing and leaves the row usable.
  await finish(page, "AbortError");
  await expect(alert).toHaveCount(0);
  await expect(installed).toHaveCount(0);

  await row.click();
  expect(await calls(page)).toBe(2);
  await finish(page, "DataError");
  await expect(alert).toContainText("アプリとして入れられませんでした");
  // The row can sit at the bottom edge; the message scrolls into view.
  await expect(alert).toBeInViewport({ ratio: 1 });
  await expect(
    alert.getByRole("link", { name: "入れ方を見る" }),
  ).toHaveAttribute("href", "/help#install");

  // Trying again clears the message.
  await row.click();
  expect(await calls(page)).toBe(3);
  await expect(alert).toHaveCount(0);
  await finish(page);
  await expect(alert).toHaveCount(0);
  await expect(installed).toBeInViewport({ ratio: 1 });
  // Browsers put the app where it is hard to find, so say how to open it.
  await expect(installed).toContainText(
    "パソコンの検索欄で「コトセト」と検索すると開けます",
  );
  await expect(row).toBeVisible();
});

test("a browser without the install API has no row", async ({ page }) => {
  const dialog = await openWithInstall(page, false);
  await expect(
    dialog.getByRole("button", { name: "定期タスクの管理", exact: true }),
  ).toBeVisible();
  await expect(dialog.getByText(ROW)).toHaveCount(0);
});

test("the page links a manifest with the id that the API needs", async ({
  page,
}) => {
  await page.goto("/help");
  const href = await page.locator('link[rel="manifest"]').getAttribute("href");
  const manifest = await (await page.request.get(href as string)).json();
  expect(manifest).toMatchObject({
    id: "/",
    start_url: "/",
    scope: "/",
    // Chrome names the installed app after `name`, not `short_name`.
    name: "コトセト",
    short_name: "コトセト",
  });
});
