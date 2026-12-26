import { expect, type Locator, type Page, test } from "@playwright/test";
import type { GoogleCalendarStatus } from "../packages/shared/src/google-calendar";
import type { Notification, Snapshot } from "../packages/shared/src/index";
import type {
  PlanLimitErrorData,
  PlanStatus,
} from "../packages/shared/src/plans";
import { openSettings } from "./settings-helper";

// Needs a server with the plan limits switched on:
// E2E_PLAN_LIMITS=1 bunx playwright test e2e/plan-limits.spec.ts
test.skip(
  process.env.E2E_PLAN_LIMITS !== "1",
  "プランの上限を入れたサーバーでだけ動かす",
);

const SELF = "プラスにすると、上限を増やせます";
const HOST = "ホストがプラスにすると、上限が増えます";
const shots = process.env.E2E_SHOTS;
async function shot(page: Page, name: string) {
  if (shots)
    await page.screenshot({
      path: `${shots}/${name}.png`,
      animations: "disabled",
    });
}
async function login(page: Page, url = "/") {
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: "demo-owner",
      url: test.info().project.use.baseURL ?? "http://127.0.0.1:8788",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.goto(url);
  await expect(page.locator(".content-tabs")).toBeVisible();
}
const planButton = (scope: Page | Locator) =>
  scope.getByRole("button", { name: "プランを見る", exact: true });
async function createProject(page: Page) {
  await page
    .getByRole("button", { name: "プロジェクトを追加", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "新しいプロジェクト",
    exact: true,
  });
  await dialog
    .getByLabel("プロジェクト名", { exact: true })
    .fill("4つ目のプロジェクト");
  await dialog
    .getByRole("button", { name: "プロジェクトを作成", exact: true })
    .click();
  return dialog;
}
// Answers uploads as the server does when the host's storage is full.
async function refuseUploads(
  page: Page,
  upgrade: PlanLimitErrorData["upgrade"],
) {
  await page.route("**/api/files/project-*", (route) =>
    route.fulfill({
      status: 403,
      json: {
        code: "FORBIDDEN",
        message: "容量の上限に達しています",
        data: { planLimit: "storage", upgrade },
      },
    }),
  );
}
async function attachToNewTask(page: Page) {
  await page
    .getByRole("button", { name: "タスクを追加", exact: true })
    .first()
    .click();
  await page.locator(".task-dialog input[type=file]").setInputFiles({
    name: "sample.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.7"),
  });
}

test("a fourth project is refused, and the prompt opens the plan screen", async ({
  page,
}) => {
  await login(page);
  const project = await createProject(page);
  // The server's own message stays; the prompt comes on top of it.
  await expect(project.getByRole("alert")).toBeVisible();
  await expect(page.getByText(SELF, { exact: true })).toHaveCount(1);
  await shot(page, "prompt-project-1440-light");
  await planButton(page).click();
  const settings = page.getByRole("dialog", { name: "設定", exact: true });
  await expect(
    settings.getByRole("heading", { name: "プラン", exact: true }),
  ).toBeVisible();
  await expect(settings.locator(".plan-current")).toContainText("フリー");
  await expect(settings.getByText("3 / 3", { exact: true })).toBeVisible();
  await expect(settings).toContainText("月 ¥480");
  await expect(settings).toContainText("年 ¥4,800");
  await expect(settings.getByRole("link")).toHaveCount(0);
  await expect(settings.getByRole("button")).toHaveText(["", "設定に戻る"]);
  await expect(page.getByText(SELF, { exact: true })).toHaveCount(0);
  // Closing the plan screen returns to the project with its input.
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  await expect(
    project.getByLabel("プロジェクト名", { exact: true }),
  ).toHaveValue("4つ目のプロジェクト");
});

test("a repeated refusal keeps a single prompt, also after closing it", async ({
  page,
}) => {
  await login(page);
  const project = await createProject(page);
  await expect(page.getByText(SELF, { exact: true })).toBeVisible();
  const create = project.getByRole("button", {
    name: "プロジェクトを作成",
    exact: true,
  });
  await create.click();
  await expect(create).toBeEnabled();
  await expect(page.getByText(SELF, { exact: true })).toHaveCount(1);
  await page.getByRole("button", { name: "Close toast", exact: true }).click();
  await expect(page.getByText(SELF, { exact: true })).toHaveCount(0);
  await expect(project).toBeVisible();
  await create.click();
  await expect(page.getByText(SELF, { exact: true })).toHaveCount(1);
});

test("the plan row opens the plan screen, and back returns to the settings", async ({
  page,
}) => {
  await login(page);
  const dialog = await openSettings(page);
  await dialog.getByRole("button", { name: "プラン", exact: true }).click();
  await expect(dialog.getByText("3 / 3", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "設定に戻る", exact: true }).click();
  await expect(
    dialog.getByRole("button", { name: "プロフィール", exact: true }),
  ).toBeVisible();
});

test("on Plus the plan screen shows the end date and no limit", async ({
  page,
}) => {
  let willRenew = true;
  await page.route("**/api/rpc/plan/status", async (route) => {
    const body = (await (await route.fetch()).json()) as { json: PlanStatus };
    Object.assign(body.json, {
      plan: "plus",
      expiresAt: "2027-01-31T15:00:00.000Z",
      trial: willRenew,
      willRenew,
    });
    await route.fulfill({ json: body });
  });
  await login(page);
  const dialog = await openSettings(page);
  const row = dialog.getByRole("button", { name: "プラン", exact: true });
  await row.click();
  const current = dialog.locator(".plan-current");
  // The date is the one in Japan.
  await expect(current).toHaveText(
    "今のプランプラス次の更新日：2027年2月1日（無料のお試し中）",
  );
  await expect(dialog.getByText("3 / 無制限", { exact: true })).toBeVisible();
  await shot(page, "plan-plus-1440-light");
  willRenew = false;
  await dialog.getByRole("button", { name: "設定に戻る", exact: true }).click();
  await row.click();
  await expect(current).toHaveText("今のプランプラス期限：2027年2月1日");
});

test("the plan screen offers a retry when it cannot be read", async ({
  page,
}) => {
  await page.route("**/api/rpc/plan/status", (route) =>
    route.fulfill({ status: 503, json: { message: "Local test failure" } }),
  );
  await login(page);
  const dialog = await openSettings(page);
  await dialog.getByRole("button", { name: "プラン", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "プランを読み込めませんでした。",
  );
  await page.unroute("**/api/rpc/plan/status");
  await dialog.getByRole("button", { name: "再読み込み", exact: true }).click();
  await expect(dialog.getByText("3 / 3", { exact: true })).toBeVisible();
});

test("the fifth view shows the prompt instead of the menu", async ({
  page,
}) => {
  await login(page);
  const add = page.getByRole("button", { name: "ビューを追加", exact: true });
  await add.click();
  await page
    .locator(".view-add-menu")
    .getByRole("button", { name: "一覧", exact: true })
    .click();
  await page.getByRole("button", { name: "設定を保存", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "ビューの設定", exact: true }),
  ).toHaveCount(0);
  await add.click();
  await expect(page.getByText(SELF, { exact: true })).toBeVisible();
  await expect(page.locator(".view-add-menu")).toHaveCount(0);
  await planButton(page).click();
  const settings = page.getByRole("dialog", { name: "設定", exact: true });
  await expect(settings.getByText("4 / 4", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  await expect(add).toBeFocused();
});

for (const [upgrade, text] of [
  ["self", SELF],
  ["host", HOST],
  ["none", null],
] as const)
  test(`a refused upload shows its message and the prompt for ${upgrade}`, async ({
    page,
  }) => {
    await refuseUploads(page, upgrade);
    await login(page, "/?project=project-web");
    await attachToNewTask(page);
    await expect(
      page.getByText("容量の上限に達しています", { exact: true }),
    ).toBeVisible();
    for (const option of [SELF, HOST])
      await expect(page.getByText(option, { exact: true })).toHaveCount(
        option === text ? 1 : 0,
      );
    await expect(planButton(page)).toHaveCount(upgrade === "self" ? 1 : 0);
    await shot(page, `prompt-upload-${upgrade}-1440-light`);
  });

test("the calendar sync cannot be turned on, only off", async ({ page }) => {
  let enabled = false;
  const saves: unknown[] = [];
  await page.route("**/api/rpc/googleCalendar/**", async (route) => {
    if (route.request().url().endsWith("/save")) {
      saves.push(route.request().postDataJSON().json);
      enabled = false;
    }
    const answer = await route.fetch({
      url: route.request().url().replace(/\w+$/, "status"),
      postData: JSON.stringify({ json: {} }),
    });
    const { json } = (await answer.json()) as { json: GoogleCalendarStatus };
    expect(json.planAllowed).toBe(false);
    // Only the Google side is made up: this server has no Google settings.
    await route.fulfill({
      json: {
        json: {
          ...json,
          available: true,
          authorized: true,
          enabled,
          version: 1,
          calendarMissing: enabled,
        },
      },
    });
  });
  await login(page);
  const open = async () => {
    const dialog = await openSettings(page);
    await dialog
      .getByRole("button", { name: "Googleカレンダー連携", exact: true })
      .click();
    await expect(
      dialog.getByText("Googleカレンダー連携は、プラスで使えます", {
        exact: true,
      }),
    ).toBeVisible();
    return dialog;
  };
  const dialog = await open();
  const toggle = dialog.getByLabel("自動同期をONにする");
  await expect(toggle).not.toBeChecked();
  await expect(toggle).toBeDisabled();
  await shot(page, "calendar-1440-light");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  enabled = true;
  await open();
  await expect(toggle).toBeChecked();
  for (const name of ["今すぐ同期", "専用カレンダーの作成をやり直す"])
    await expect(
      dialog.getByRole("button", { name, exact: true }),
    ).toBeDisabled();
  const save = dialog.getByRole("button", { name: "設定を保存", exact: true });
  await expect(save).toBeDisabled();
  await toggle.uncheck();
  await save.click();
  await expect(dialog.getByRole("status")).toContainText(
    "同期設定を保存しました",
  );
  expect(saves).toMatchObject([{ enabled: false }]);
});

test("completed tasks and the retention notice follow the plan", async ({
  page,
}) => {
  await page.route("**/api/rpc/snapshot", async (route) => {
    const answer = await route.fetch();
    const body = (await answer.json()) as { json: Snapshot };
    const notice: Notification = {
      id: "retention-test",
      projectId: "project-web",
      kind: "retention",
      taskId: null,
      messageId: null,
      title: "完了したタスクの保存期間が変わります",
      readAt: null,
      createdAt: "2026-12-26T00:00:00.000Z",
    };
    body.json.notifications = [notice];
    await route.fulfill({ json: body });
  });
  await login(page);
  await page.getByRole("button", { name: "過去のタスク", exact: true }).click();
  await expect(page.locator(".completed-history")).toContainText(
    "半年または3年保存",
  );
  await expect(page.locator(".completed-history-notice")).toHaveText(
    "タスク保存期間は、プロジェクトにより完了から半年または3年です。期間を過ぎたタスクは、古い順にチーム全員の共有データから削除されます。",
  );
  const settings = await openSettings(page, "completed");
  await expect(settings).not.toContainText("1年");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "通知 1件", exact: true }).click();
  const item = page.locator(".notification-item");
  await expect(item).toContainText("保存期間のお知らせ");
  await item.click();
  await expect(
    page.getByRole("heading", { name: "Webサイト制作", level: 1 }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "タスクビュー", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
});

for (const width of [1280, 390])
  for (const theme of ["light", "dark"] as const)
    test(`the plan screen and the prompt fit at ${width} in ${theme}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
      await page.emulateMedia({ colorScheme: theme });
      await login(page);
      const settings = await openSettings(page);
      await shot(page, `settings-${width}-${theme}`);
      await settings
        .getByRole("button", { name: "プラン", exact: true })
        .click();
      await expect(settings.getByText("3 / 3", { exact: true })).toBeVisible();
      await shot(page, `plan-${width}-${theme}`);
      const overflow = () =>
        settings.evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(await overflow()).toBe(0);
      await settings.evaluate((el) => el.scrollTo(0, el.scrollHeight));
      await shot(page, `plan-${width}-${theme}-bottom`);
      await page.keyboard.press("Escape");
      if (width === 390)
        await page
          .getByRole("button", { name: "メニューを開く", exact: true })
          .click();
      await createProject(page);
      await expect(planButton(page)).toBeInViewport({ ratio: 1 });
      await shot(page, `prompt-${width}-${theme}`);
    });
