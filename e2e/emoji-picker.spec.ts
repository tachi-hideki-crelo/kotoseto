import { expect, type Page, test } from "@playwright/test";

async function openPicker(page: Page) {
  const dialog = page.getByRole("dialog", {
    name: "新しいプロジェクト",
    exact: true,
  });
  await dialog
    .getByRole("button", { name: "プロジェクトの絵文字を選択", exact: true })
    .click();
  return dialog.getByRole("group", {
    name: "プロジェクトの絵文字",
    exact: true,
  });
}
async function openNewProject(page: Page) {
  const menu = page.getByRole("button", {
    name: "メニューを開く",
    exact: true,
  });
  if (await menu.isVisible()) await menu.click();
  await page
    .getByRole("button", { name: "プロジェクトを追加", exact: true })
    .click();
}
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
  await page.goto("/");
  await expect(
    page.getByRole("button", {
      name: "すべてのタスクの詳細を見る",
      exact: true,
    }),
  ).toBeVisible();
});

test("an emoji is found by words, never saves the form, and is offered again", async ({
  page,
}) => {
  const creations: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("/projects/create"))
      creations.push(request.url());
  });
  await openNewProject(page);
  const dialog = page.getByRole("dialog", {
    name: "新しいプロジェクト",
    exact: true,
  });
  await dialog.getByLabel("プロジェクト名").fill("絵文字の確認");
  let picker = await openPicker(page);
  await expect(picker.getByText("最近使ったもの")).toHaveCount(0);
  const search = picker.getByRole("searchbox", {
    name: "絵文字を検索",
    exact: true,
  });
  await search.fill("ぞぞぞ");
  await expect(picker.getByText(/^見つかりませんでした/)).toBeVisible();
  await search.fill("カイモノ");
  await search.press("Enter");
  await expect(dialog).toBeVisible();
  expect(creations).toEqual([]);
  // The input method's own Escape leaves the picker open.
  await search.dispatchEvent("keydown", { key: "Escape", isComposing: true });
  await expect(search).toHaveValue("カイモノ");
  await picker.getByRole("button", { name: "絵文字 🛒", exact: true }).click();
  const trigger = dialog.getByRole("button", {
    name: "プロジェクトの絵文字を選択",
    exact: true,
  });
  await expect(trigger).toHaveText("🛒");
  await expect(trigger).toBeFocused();

  picker = await openPicker(page);
  await expect(
    picker.getByText("最近使ったもの", { exact: true }),
  ).toBeVisible();
  await expect(
    picker.getByRole("button", { name: "絵文字 🛒", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await picker.getByRole("button", { name: "食べ物", exact: true }).click();
  await expect(
    picker.getByRole("button", { name: "絵文字 🍙", exact: true }),
  ).toBeVisible();
  // Another group starts at its top, however far this one was scrolled.
  await picker
    .getByRole("button", { name: "絵文字 🍽️", exact: true })
    .scrollIntoViewIfNeeded();
  await picker.getByRole("button", { name: "仕事", exact: true }).click();
  await expect(
    picker.getByRole("button", { name: "絵文字なし", exact: true }),
  ).toBeInViewport();
  await picker.getByRole("button", { name: "絵文字なし", exact: true }).click();
  await expect(trigger).toHaveText("");
});

test("a broken memory of recent emojis does not stop the picker", async ({
  page,
}) => {
  await page.evaluate(() =>
    localStorage.setItem("kotoseto.recent-emojis.demo-owner", '["<b>",{"a":1'),
  );
  await openNewProject(page);
  const picker = await openPicker(page);
  await expect(
    picker.getByRole("button", { name: "絵文字 🎨", exact: true }),
  ).toBeVisible();
  await expect(picker.getByText("最近使ったもの")).toHaveCount(0);
});

for (const colorScheme of ["light", "dark"] as const)
  test(`the picker fits a narrow phone (${colorScheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width: 360, height: 740 });
    await openNewProject(page);
    const picker = await openPicker(page);
    await picker.scrollIntoViewIfNeeded();
    const before = await picker.boundingBox();
    expect(before && before.x >= 0 && before.x + before.width <= 360).toBe(
      true,
    );
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth,
      ),
    ).toBe(true);
    // The groups stay on one line, which is swiped through.
    const first = await picker
      .getByRole("button", { name: "よく使う", exact: true })
      .boundingBox();
    const last = await picker
      .getByRole("button", { name: "記号", exact: true })
      .boundingBox();
    expect(last?.y).toBe(first?.y);
    for (const button of await picker.getByRole("button").all()) {
      const box = await button.boundingBox();
      expect(box?.width).toBeGreaterThanOrEqual(44);
      expect(box?.height).toBeGreaterThanOrEqual(44);
    }
    await page.screenshot({
      path: test.info().outputPath(`picker-${colorScheme}.png`),
    });
    await picker.getByRole("button", { name: "記号", exact: true }).click();
    expect((await picker.boundingBox())?.height).toBe(before?.height);
    // Nor does a search move the form, whether it finds anything or not.
    const search = picker.getByRole("searchbox");
    for (const words of ["くだもの", "ぞぞぞ"]) {
      await search.fill(words);
      expect((await picker.boundingBox())?.height).toBe(before?.height);
    }
    await picker.getByRole("button", { name: "食べ物", exact: true }).click();
    await expect(search).toHaveValue("");
    await expect(
      picker.getByRole("button", { name: "絵文字 🍙", exact: true }),
    ).toBeVisible();
  });
