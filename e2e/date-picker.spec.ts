import { expect, test } from "@playwright/test";

test.beforeEach(async ({ page }) => {
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: "demo-owner",
      url: test.info().project.use.baseURL ?? "http://127.0.0.1:8788",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.clock.install({ time: new Date("2026-12-15T03:00:00Z") });
  await page.goto("/?project=project-web");
  await page
    .getByRole("button", { name: "タスクを追加", exact: true })
    .first()
    .click();
});

test("large date calendar selects, saves and reopens a deadline across a year boundary", async ({
  page,
}) => {
  const title = `カレンダーから選択 ${crypto.randomUUID()}`;
  await page.getByLabel("タスク名", { exact: true }).fill(title);
  await page.getByLabel("期限", { exact: true }).selectOption("date");
  await page.getByLabel("期限の日付", { exact: true }).click();
  const calendar = page.getByRole("dialog", {
    name: "期限の日付を選択",
    exact: true,
  });
  await expect(calendar).toBeVisible();
  const box = await calendar.boundingBox();
  expect(box?.width).toBeGreaterThanOrEqual(550);
  const day = calendar.getByRole("button", {
    name: "2026年12月15日",
    exact: true,
  });
  expect((await day.boundingBox())?.height).toBeGreaterThanOrEqual(54);
  await calendar.getByRole("button", { name: "次の月", exact: true }).click();
  await calendar
    .getByRole("button", { name: "2027年1月12日", exact: true })
    .click();
  await expect(page.getByLabel("期限の日付", { exact: true })).toHaveValue(
    "2027-01-12",
  );
  await page.getByRole("button", { name: "タスクを作成", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  const row = page.locator(".task-row").filter({ hasText: title }).first();
  await row.getByText(title, { exact: true }).click();
  await expect(page.getByLabel("期限の日付", { exact: true })).toHaveValue(
    "2027-01-12",
  );
  await page.getByLabel("期限の日付", { exact: true }).click();
  await expect(
    calendar.getByRole("button", { name: "2027年1月12日", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(calendar).toHaveCount(0);
  await expect(
    page.getByRole("dialog", { name: "タスクの詳細", exact: true }),
  ).toBeVisible();
});

test("phone calendar fits the screen, chooses a date without a keyboard and clears it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await page.getByLabel("期限", { exact: true }).selectOption("date");
  await page.getByLabel("期限の日付", { exact: true }).click();
  const calendar = page.getByRole("dialog", {
    name: "期限の日付を選択",
    exact: true,
  });
  await expect(calendar).toBeVisible();
  expect(
    await calendar.evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
  await calendar
    .getByRole("button", { name: "2026年12月21日", exact: true })
    .click();
  await expect(page.getByLabel("期限の日付", { exact: true })).toHaveValue(
    "2026-12-21",
  );
  await expect(page.getByLabel("期限の日付", { exact: true })).toHaveAttribute(
    "readonly",
    "",
  );
  await page.getByLabel("期限の日付", { exact: true }).click();
  await calendar
    .getByRole("button", { name: "日付をクリア", exact: true })
    .click();
  await expect(page.getByLabel("期限", { exact: true })).toHaveValue("none");
});

test("timed deadlines use the calendar date and retain their Japan time", async ({
  page,
}) => {
  await page.getByLabel("期限", { exact: true }).selectOption("time");
  await page
    .getByLabel("期限の日時の日付（日本時間）", { exact: true })
    .click();
  await page
    .getByRole("dialog", {
      name: "期限の日時の日付（日本時間）を選択",
      exact: true,
    })
    .getByRole("button", { name: "2026年12月22日", exact: true })
    .click();
  await expect(
    page.getByLabel("期限の時刻（日本時間）", { exact: true }),
  ).toHaveValue("09:00");
  await page
    .getByLabel("期限の時刻（日本時間）", { exact: true })
    .fill("14:30");
  await page
    .getByLabel("期限の日時の日付（日本時間）", { exact: true })
    .click();
  await page
    .getByRole("button", { name: "2026年12月23日", exact: true })
    .click();
  await expect(
    page.getByLabel("期限の時刻（日本時間）", { exact: true }),
  ).toHaveValue("14:30");
});
