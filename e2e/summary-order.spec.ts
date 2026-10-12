import { expect, type Page, test } from "@playwright/test";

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
  await expect(page.locator(".overview-strip")).toBeVisible();
}
async function order(page: Page) {
  return page
    .locator(".overview-strip .overview-item")
    .evaluateAll((items) =>
      items.map((item) =>
        [...item.classList].find((name) =>
          /^overview-(all|today|upcoming|overdue|completed|todo|in_progress)$/.test(
            name,
          ),
        ),
      ),
    );
}
async function drag(page: Page, from: string, to: string) {
  const first = await page
    .locator(`.overview-strip .overview-${from}`)
    .boundingBox();
  const last = await page
    .locator(`.overview-strip .overview-${to}`)
    .boundingBox();
  if (!first || !last) throw new Error("Card coordinates are missing");
  await page.mouse.move(first.x + first.width / 2, first.y + first.height / 2);
  await page.mouse.down();
  await page.mouse.move(
    first.x + first.width / 2 + 12,
    first.y + first.height / 2,
    { steps: 3 },
  );
  await expect(page.locator(".overview-drag-overlay")).toBeVisible();
  await page.mouse.move(last.x + last.width / 2, last.y + last.height / 2, {
    steps: 12,
  });
  await page.mouse.up();
  await expect(page.locator(".overview-strip")).toHaveAttribute(
    "aria-busy",
    "false",
  );
}

test("whole summary cards reorder by dragging, survive settings and reload, and still open details", async ({
  page,
}) => {
  await login(page);
  const before = await order(page);
  const from = before.at(-1)?.replace("overview-", "");
  const to = before[0]?.replace("overview-", "");
  if (!from || !to) throw new Error("Summary cards are missing");
  await drag(page, from, to);
  const expected = [`overview-${from}`, ...before.slice(0, -1)];
  await expect.poll(() => order(page)).toEqual(expected);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page
    .getByRole("button", { name: "表示するカード", exact: true })
    .click();
  await page.getByRole("button", { name: "保存する", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect.poll(() => order(page)).toEqual(expected);
  await page.reload();
  await expect.poll(() => order(page)).toEqual(expected);
  await page.locator(`.overview-strip .overview-${from}`).click();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await page.getByRole("button", { name: "閉じる", exact: true }).click();
  // Restore the layout for other tests sharing this personal workspace.
  await drag(page, from, before.at(-2)?.replace("overview-", "") ?? to);
  await expect.poll(() => order(page)).toEqual(before);
});

test("keyboard reordering can be cancelled and failed saves restore the previous order", async ({
  page,
}) => {
  await login(page);
  const before = await order(page);
  const first = page.locator(".overview-strip .overview-item").first();
  await first.focus();
  await page.keyboard.press("Space", { delay: 30 });
  await expect(page.locator(".overview-drag-overlay")).toBeVisible();
  await page.keyboard.press("ArrowRight", { delay: 30 });
  await page.keyboard.press("Escape");
  await expect(page.locator(".overview-drag-overlay")).toHaveCount(0);
  await expect.poll(() => order(page)).toEqual(before);
  await page.route("**/api/rpc/layout/save", (route) => route.abort());
  const from = before.at(-1)?.replace("overview-", "");
  const to = before[0]?.replace("overview-", "");
  if (!from || !to) throw new Error("Summary cards are missing");
  await drag(page, from, to);
  await expect(
    page.getByRole("alert").filter({ hasText: "並び順を保存できませんでした" }),
  ).toBeVisible();
  await expect.poll(() => order(page)).toEqual(before);
});

test("keyboard reordering saves while Enter continues to open summary details", async ({
  page,
}) => {
  await login(page);
  const before = await order(page);
  const first = page.locator(".overview-strip .overview-item").first();
  await first.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await first.focus();
  await page.keyboard.press("Space", { delay: 30 });
  await expect(page.locator(".overview-drag-overlay")).toBeVisible();
  await page.keyboard.press("ArrowRight", { delay: 30 });
  await page.keyboard.press("Space");
  await expect(page.locator(".overview-drag-overlay")).toHaveCount(0);
  const expected = [before[1], before[0], ...before.slice(2)];
  await expect.poll(() => order(page)).toEqual(expected);
  await page.reload();
  await expect.poll(() => order(page)).toEqual(expected);
  const from = before[0]?.replace("overview-", "");
  const to = before[1]?.replace("overview-", "");
  if (!from || !to) throw new Error("Summary cards are missing");
  await drag(page, from, to);
  await expect.poll(() => order(page)).toEqual(before);
});
