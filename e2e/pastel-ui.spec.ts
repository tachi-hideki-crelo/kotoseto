import { expect, type Page, test } from "@playwright/test";
import { closeChatComposer, openChatComposer } from "./chat-helper";
import { openSettings } from "./settings-helper";

const screenshots = "output/ui-refresh/2026-10-10";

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
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "ワークスペース", exact: true }),
  ).toBeVisible();
}

async function project(page: Page) {
  if (await page.getByRole("button", { name: "メニューを開く" }).isVisible()) {
    await page.getByRole("button", { name: "メニューを開く" }).click();
  }
  await page
    .getByRole("navigation", { name: "プロジェクト", exact: true })
    .getByRole("button", { name: /Webサイト制作/ })
    .click();
  await expect(
    page.getByRole("heading", { name: "Webサイト制作", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".fc-toolbar-title")).toBeVisible();
}

async function theme(page: Page, value: "light" | "dark") {
  if (await page.getByRole("button", { name: "メニューを開く" }).isVisible()) {
    await page.getByRole("button", { name: "メニューを開く" }).click();
  }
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
}

async function noOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  for (const dialog of await page.getByRole("dialog").all()) {
    expect(
      await dialog.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
  }
}

async function readableText(page: Page) {
  const failures = await page.evaluate(() => {
    const selectors = [
      ".breadcrumbs",
      ".eyebrow",
      ".page-heading p",
      ".overview-item > span:not(.stat-icon)",
      ".overview-item > strong",
      ".task-name > span:first-child",
      ".project-badge",
      ".priority",
      ".due",
      ".board-heading .status",
      ".panel-header h2",
      ".count",
      ".primary-button",
      ".personal-layout-label",
      ".fc-daygrid-day-number",
      ".fc-col-header-cell-cushion",
      ".calendar-caption",
      ".message-body",
      ".message-meta strong",
      ".message-meta time",
      ".message-task-button",
      ".converted-task",
      ".chat-intro p",
      ".chat-tip p",
      ".composer-hint",
    ];
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Color inspection is unavailable");
    function rgba(value: string) {
      if (!context) throw new Error("Color inspection is unavailable");
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = value;
      context.fillRect(0, 0, 1, 1);
      return Array.from(context.getImageData(0, 0, 1, 1).data);
    }
    function blend(foreground: number[], background: number[]) {
      const alpha = foreground[3] / 255;
      return foreground
        .slice(0, 3)
        .map((value, index) => value * alpha + background[index] * (1 - alpha));
    }
    function luminance(rgb: number[]) {
      const values = rgb.map((value) => {
        const channel = value / 255;
        return channel <= 0.04045
          ? channel / 12.92
          : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return values[0] * 0.2126 + values[1] * 0.7152 + values[2] * 0.0722;
    }
    const failures: { selector: string; text: string; ratio: number }[] = [];
    for (const selector of selectors) {
      for (const element of document.querySelectorAll<HTMLElement>(selector)) {
        if (!element.getClientRects().length || !element.textContent?.trim())
          continue;
        const ancestors: HTMLElement[] = [];
        let ancestor: HTMLElement | null = element;
        while (ancestor) {
          ancestors.unshift(ancestor);
          ancestor = ancestor.parentElement;
        }
        let background = [255, 255, 255];
        for (const parent of ancestors)
          background = blend(
            rgba(getComputedStyle(parent).backgroundColor),
            background,
          );
        const foreground = blend(
          rgba(getComputedStyle(element).color),
          background,
        );
        const light = luminance(foreground),
          dark = luminance(background);
        const ratio =
          (Math.max(light, dark) + 0.05) / (Math.min(light, dark) + 0.05);
        if (ratio < 4.5)
          failures.push({
            selector,
            text: element.textContent.trim().slice(0, 50),
            ratio,
          });
      }
    }
    return failures;
  });
  expect(
    failures,
    "Main labels and task text must meet WCAG AA contrast in both themes",
  ).toEqual([]);
}

test("project navigation, overview and all configuration dialogs stay accessible", async ({
  page,
}) => {
  await login(page);
  await page.setViewportSize({ width: 1672, height: 1040 });
  await theme(page, "light");
  await project(page);
  await expect(
    page
      .getByRole("navigation", { name: "プロジェクト", exact: true })
      .getByRole("button", { name: /Webサイト制作/ }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    page.getByRole("region", { name: "タスクの概要" }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "未着手の詳細を見る", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "進行中の詳細を見る", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "チームの進捗の詳細を見る", exact: true }),
  ).toHaveCount(0);
  for (const card of ["todo", "in_progress"])
    await expect(page.locator(`.overview-${card} strong`)).toHaveText(/^\d+$/);
  await page.screenshot({
    path: `${screenshots}/desktop-light.png`,
    fullPage: true,
  });

  await page.keyboard.press("Meta+k");
  await expect(page.getByLabel("タスクを検索", { exact: true })).toBeFocused();
  await page
    .getByRole("button", { name: "プロジェクトの設定", exact: true })
    .click();
  await expect(
    page.getByRole("dialog", { name: "プロジェクトの設定" }),
  ).toBeVisible();
  await noOverflow(page);
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "タスク一覧の表示設定", exact: true })
    .click();
  await expect(page.getByLabel("ビューの名前", { exact: true })).toBeVisible();
  await noOverflow(page);
  await page.keyboard.press("Escape");
  await page
    .getByRole("navigation", { name: "メインメニュー", exact: true })
    .getByRole("button", { name: /^通知(?: \d+)?$/ })
    .click();
  await expect(
    page.getByRole("dialog", { name: "通知", exact: true }),
  ).toBeVisible();
  await noOverflow(page);
  await page.keyboard.press("Escape");
  await page
    .getByRole("button", { name: "自分のタスク", exact: false })
    .click();
  await expect(
    page.getByRole("heading", { name: "自分のタスク", exact: true }),
  ).toBeVisible();
});

test("both themes keep task content readable across desktop and tablet widths", async ({
  page,
}) => {
  await login(page);
  await project(page);
  const title = await page
    .locator(".task-name > span:first-child")
    .first()
    .textContent();
  for (const value of ["light", "dark"] as const) {
    await theme(page, value);
    await readableText(page);
    for (const width of [768, 1024, 1190, 1440, 1920]) {
      await page.setViewportSize({ width, height: 1040 });
      await noOverflow(page);
      await expect(
        page.locator(".task-name > span:first-child").first(),
      ).toHaveText(title ?? "");
    }
    await page.screenshot({
      path: `${screenshots}/desktop-${value}-wide.png`,
      fullPage: true,
    });
    await page.getByRole("button", { name: /^チャット/ }).click();
    await readableText(page);
    await noOverflow(page);
    await page.screenshot({
      path: `${screenshots}/desktop-chat-${value}.png`,
      fullPage: true,
    });
    await page
      .getByRole("button", { name: "タスクビュー", exact: true })
      .click();
  }
  await theme(page, "light");
});

for (const width of [360, 390, 768]) {
  test(`mobile navigation, project forms and chat at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await login(page);
    await project(page);
    await noOverflow(page);
    await page
      .getByRole("button", { name: "プロジェクトの設定", exact: true })
      .click();
    await noOverflow(page);
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "閉じる", exact: true })
      .click();
    await page
      .getByRole("button", { name: "タスク一覧の表示設定", exact: true })
      .click();
    await noOverflow(page);
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "閉じる", exact: true })
      .click();
    await page
      .getByRole("button", { name: "タスクを追加", exact: true })
      .first()
      .click();
    await expect(page.getByLabel("タスク名", { exact: true })).toBeVisible();
    await noOverflow(page);
    const labelLines = await page
      .locator(".task-properties label")
      .evaluateAll((labels) =>
        labels.map((label) => {
          const range = document.createRange();
          range.selectNodeContents(label);
          return range.getClientRects().length;
        }),
      );
    expect(labelLines).toEqual([1, 1, 1, 1, 1, 1]);
    await expect(page.locator(".task-properties label")).toHaveText([
      "プロジェクト",
      "ステータス",
      "優先度",
      "担当者",
      "開始",
      "期限",
    ]);
    const save = page.getByRole("button", {
      name: "タスクを作成",
      exact: true,
    });
    await save.scrollIntoViewIfNeeded();
    await expect(save).toBeInViewport({ ratio: 1 });
    if (width === 390)
      await page.screenshot({ path: `${screenshots}/mobile-task-editor.png` });
    await page.keyboard.press("Escape");
    if (width === 390)
      await page.screenshot({
        path: `${screenshots}/mobile-light.png`,
        fullPage: true,
      });
    await page.getByRole("button", { name: /^チャット/ }).click();
    await openChatComposer(page);
    await page
      .getByLabel("メッセージ", { exact: true })
      .fill("入力中の内容も読みやすく表示されます");
    await noOverflow(page);
    if (width === 390)
      await page.screenshot({
        path: `${screenshots}/mobile-chat.png`,
        fullPage: true,
      });
    await closeChatComposer(page);
    await page.getByRole("button", { name: "メニューを開く" }).click();
    await page.getByRole("button", { name: "設定", exact: true }).click();
    await noOverflow(page);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "ホーム", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "ワークスペース", exact: true }),
    ).toBeVisible();
  });
}

test("long Japanese task titles wrap completely on a small phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 900 });
  await login(page);
  const title = `スマートフォンでも長いタスク名を最後まで読めるかを確認するためのタスクです・表示幅と操作性を確認 ${Date.now()}`;
  await page
    .getByRole("button", { name: "タスクを追加", exact: true })
    .first()
    .click();
  await page.getByLabel("タスク名", { exact: true }).fill(title);
  await page.getByRole("button", { name: "タスクを作成", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByLabel("タスクを検索", { exact: true }).fill(title);
  const text = page
    .locator(".task-row .task-name > span:first-child")
    .filter({ hasText: title });
  await expect(text).toHaveText(title);
  const bounds = await text.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const lines = Array.from(range.getClientRects());
    const parent = element.getBoundingClientRect();
    return {
      lines: lines.length,
      fits: lines.every(
        (line) =>
          line.left >= parent.left - 1 && line.right <= parent.right + 1,
      ),
    };
  });
  expect(bounds.lines).toBeGreaterThan(1);
  expect(bounds.fits).toBe(true);
  await noOverflow(page);
  await page.screenshot({
    path: `${screenshots}/mobile-long-title.png`,
    fullPage: true,
  });
  await text.click();
  await expect(page.getByLabel("タスク名", { exact: true })).toHaveValue(title);
});

test("login card remains readable and fits small screens after logout", async ({
  page,
}) => {
  await login(page);
  await page
    .getByRole("button", { name: "プロフィールを開く", exact: true })
    .click();
  await page.getByRole("button", { name: "ログアウト", exact: true }).click();
  await expect(
    page.getByRole("button", { name: /Googleでログイン/ }),
  ).toBeVisible();
  await page.screenshot({
    path: `${screenshots}/login-desktop.png`,
    fullPage: true,
  });
  await page.setViewportSize({ width: 360, height: 800 });
  await noOverflow(page);
  await expect(
    page.getByRole("heading", { name: /チームの仕事を/ }),
  ).toBeVisible();
  await page.screenshot({
    path: `${screenshots}/login-mobile.png`,
    fullPage: true,
  });
});
