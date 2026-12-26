import { expect, type Page, test } from "@playwright/test";
import appConfig from "../apps/native/app.json" with { type: "json" };
import type {
  CalendarSettings,
  GoogleCalendarStatus,
} from "../packages/shared/src/google-calendar";
import { GOOGLE_CALENDAR_SCOPES } from "../packages/shared/src/google-calendar";
import { openSettings } from "./settings-helper";

const baseline: GoogleCalendarStatus = {
  available: true,
  authorized: true,
  enabled: false,
  taskScope: "assigned",
  projectIds: [],
  version: 0,
  calendarCreated: false,
  calendarMissing: false,
  syncing: false,
  lastSyncAt: null,
  error: null,
  creationUncertain: false,
  planAllowed: true,
};
test("a successful background retry initializes the form after the first request fails", async ({
  page,
}) => {
  await page.clock.install();
  await mock(page);
  let fail = true;
  await page.route("**/api/rpc/googleCalendar/status", (route) => {
    if (fail) {
      fail = false;
      return route.fulfill({
        status: 503,
        json: { message: "Local test failure" },
      });
    }
    return route.fallback();
  });
  await login(page);
  const dialog = await openSettings(page);
  await dialog
    .getByRole("button", { name: "Googleカレンダー連携", exact: true })
    .click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await page.clock.fastForward(11000);
  await expect(
    dialog.getByLabel("同期するタスク", { exact: true }),
  ).toHaveValue("assigned");
  await expect(dialog.getByLabel("自動同期をONにする")).toBeEnabled();
});
async function mock(page: Page, patch: Partial<GoogleCalendarStatus> = {}) {
  let status = { ...baseline, ...patch };
  const saves: CalendarSettings[] = [],
    actions: string[] = [];
  await page.route("**/api/rpc/googleCalendar/**", async (route) => {
    const action =
      new URL(route.request().url()).pathname.split("/").at(-1) ?? "";
    actions.push(action);
    if (action === "save") {
      const input = route.request().postDataJSON().json as CalendarSettings;
      saves.push(input);
      status = { ...status, ...input, version: status.version + 1 };
    }
    if (action === "restartCreation")
      status = {
        ...status,
        version: status.version + 1,
        creationUncertain: false,
        calendarMissing: false,
      };
    await route.fulfill({
      json: { json: action === "sync" ? { queued: true } : status },
    });
  });
  return {
    saves,
    actions,
    change: (patch: Partial<GoogleCalendarStatus>) => {
      status = { ...status, ...patch };
    },
  };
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
async function open(page: Page) {
  const dialog = await openSettings(page);
  await dialog
    .getByRole("button", { name: "Googleカレンダー連携", exact: true })
    .click();
  await expect(
    dialog.getByRole("heading", { name: "Googleカレンダー連携", exact: true }),
  ).toBeVisible();
  return dialog;
}
test("polling preserves a save conflict until the user reloads the current version", async ({
  page,
}) => {
  await page.clock.install();
  const model = await mock(page);
  let conflict = true;
  await page.route("**/api/rpc/googleCalendar/save", (route) =>
    conflict
      ? route.fulfill({
          status: 409,
          json: {
            json: {
              defined: false,
              code: "CONFLICT",
              status: 409,
              message:
                "別の画面で設定が変更されました。読み込み直してください。",
            },
          },
        })
      : route.fallback(),
  );
  await login(page);
  const dialog = await open(page);
  model.change({ version: 1 });
  await dialog.getByRole("button", { name: "設定を保存", exact: true }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await page.clock.fastForward(11000);
  await expect
    .poll(() => model.actions.filter((a) => a === "status").length)
    .toBeGreaterThan(1);
  await expect(dialog.getByRole("alert")).toBeVisible();
  await dialog.getByRole("button", { name: "再読み込み", exact: true }).click();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  conflict = false;
  await dialog.getByRole("button", { name: "設定を保存", exact: true }).click();
  await expect(dialog.getByRole("status")).toContainText(
    "同期設定を保存しました",
  );
  expect(model.saves[0].version).toBe(1);
});
for (const scenario of ["authorization revoked", "project removed"]) {
  test(`synchronization can be turned OFF after ${scenario}`, async ({
    page,
  }) => {
    const model = await mock(page, {
      enabled: true,
      version: 1,
      authorized: scenario !== "authorization revoked",
      taskScope: "projects",
      projectIds: ["removed-project"],
    });
    await login(page);
    const dialog = await open(page),
      toggle = dialog.getByLabel("自動同期をONにする");
    await expect(toggle).toBeChecked();
    await expect(toggle).toBeEnabled();
    await toggle.uncheck();
    await expect(
      dialog.getByRole("button", { name: "設定を保存", exact: true }),
    ).toBeEnabled();
    await dialog
      .getByRole("button", { name: "設定を保存", exact: true })
      .click();
    await expect(dialog.getByRole("status")).toContainText(
      "同期設定を保存しました",
    );
    expect(model.saves).toEqual([
      { enabled: false, taskScope: "projects", projectIds: [], version: 1 },
    ]);
  });
}
test("settings shows the deployed version and the default personal scope, with navigation back and outside close", async ({
  page,
}) => {
  await mock(page);
  await login(page);
  const dialog = await open(page);
  await expect(
    dialog.getByText(`コトセト Web バージョン ${appConfig.expo.version}`, {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    dialog.getByLabel("同期するタスク", { exact: true }),
  ).toHaveValue("assigned");
  await expect(dialog.getByLabel("自動同期をONにする")).not.toBeChecked();
  await dialog.getByRole("button", { name: "設定に戻る", exact: true }).click();
  await expect(
    dialog.getByRole("button", { name: "表示テーマ", exact: true }),
  ).toBeVisible();
  await page.mouse.click(8, 8);
  await expect(dialog).toHaveCount(0);
});
test("saves a strict project selection and polling leaves a draft untouched", async ({
  page,
}) => {
  await page.clock.install();
  const model = await mock(page);
  await login(page, "/?settings=google-calendar");
  const dialog = page.getByRole("dialog", { name: "設定", exact: true });
  await expect(dialog.getByLabel("同期するタスク")).toHaveValue("assigned");
  await dialog.getByLabel("同期するタスク").selectOption("projects");
  await dialog.getByLabel("自動同期をONにする").check();
  await expect(
    dialog.getByRole("button", { name: "設定を保存", exact: true }),
  ).toBeDisabled();
  await dialog.getByLabel("Webサイト制作", { exact: true }).check();
  await dialog.getByRole("button", { name: "設定を保存", exact: true }).click();
  await expect(dialog.getByRole("status")).toContainText(
    "同期設定を保存しました",
  );
  expect(model.saves).toEqual([
    {
      enabled: true,
      taskScope: "projects",
      projectIds: ["project-web"],
      version: 0,
    },
  ]);
  await dialog.getByLabel("ブランドデザイン", { exact: true }).check();
  await page.clock.fastForward(11000);
  await expect
    .poll(() => model.actions.filter((a) => a === "status").length)
    .toBeGreaterThan(1);
  await expect(
    dialog.getByLabel("ブランドデザイン", { exact: true }),
  ).toBeChecked();
  await dialog.getByRole("button", { name: "設定を保存", exact: true }).click();
  await expect.poll(() => model.saves.length).toBe(2);
  expect(model.saves[1].version).toBe(1);
  await page.screenshot({
    path: "output/google-calendar/2026-10-15/pc-calendar-settings.png",
    animations: "disabled",
  });
});
test("OAuth asks only for the dedicated calendar and metadata grants, rejecting a non-Google redirect", async ({
  page,
}) => {
  await mock(page, { authorized: false });
  let body: Record<string, unknown> = {};
  await page.route("**/api/auth/link-social", async (route) => {
    body = route.request().postDataJSON();
    await route.fulfill({
      json: { url: "https://untrusted.example.test/oauth" },
    });
  });
  await login(page);
  const dialog = await open(page);
  await expect(dialog.getByLabel("自動同期をONにする")).toBeDisabled();
  await dialog
    .getByRole("button", { name: "Googleアカウントを連携", exact: true })
    .click();
  await expect(dialog.getByRole("alert")).toContainText(
    "Googleの連携先を確認できませんでした",
  );
  expect(body).toMatchObject({
    provider: "google",
    scopes: [...GOOGLE_CALENDAR_SCOPES],
    disableRedirect: true,
    additionalParams: {
      access_type: "offline",
      prompt: "consent select_account",
    },
  });
  expect(body.callbackURL).toBe(
    new URL(page.url()).origin + "/?settings=google-calendar",
  );
  expect(new URL(page.url()).hostname).toBe("127.0.0.1");
});
test("creation recovery requires an explicit confirmation and sync errors stay visible", async ({
  page,
}) => {
  const model = await mock(page, {
    enabled: true,
    version: 1,
    creationUncertain: true,
    error:
      "専用カレンダーの作成結果を確認しています。時間をおいて再試行してください。",
  });
  await login(page);
  const dialog = await open(page);
  await dialog
    .getByRole("button", {
      name: "専用カレンダーの作成をやり直す",
      exact: true,
    })
    .click();
  expect(model.actions).not.toContain("restartCreation");
  await dialog.getByRole("button", { name: "キャンセル", exact: true }).click();
  expect(model.actions).not.toContain("restartCreation");
  await dialog.getByRole("button", { name: "今すぐ同期", exact: true }).click();
  await expect(dialog.getByRole("status")).toContainText(
    "同期を受け付けました",
  );
  await expect(dialog.getByRole("alert")).toContainText(
    "専用カレンダーの作成結果",
  );
  await dialog
    .getByRole("button", {
      name: "専用カレンダーの作成をやり直す",
      exact: true,
    })
    .click();
  await dialog
    .getByRole("button", { name: "確認して作成をやり直す", exact: true })
    .click();
  await expect
    .poll(() => model.actions.filter((a) => a === "restartCreation").length)
    .toBe(1);
  await expect(
    dialog.getByRole("button", {
      name: "専用カレンダーの作成をやり直す",
      exact: true,
    }),
  ).toHaveCount(0);
});
