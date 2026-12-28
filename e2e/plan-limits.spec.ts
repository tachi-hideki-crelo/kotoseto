import { expect, type Locator, type Page, test } from "@playwright/test";
import type { GoogleCalendarStatus } from "../packages/shared/src/google-calendar";
import type { Notification, Snapshot } from "../packages/shared/src/index";
import type {
  PlanLimitErrorData,
  PlanStatus,
} from "../packages/shared/src/plans";
import { openChatComposer } from "./chat-helper";
import { openSettings } from "./settings-helper";

// Needs a server with the plan limits switched on:
// E2E_PLAN_LIMITS=1 bunx playwright test e2e/plan-limits.spec.ts
test.skip(
  process.env.E2E_PLAN_LIMITS !== "1",
  "プランの上限を入れたサーバーでだけ動かす",
);

// The page may refetch the snapshot just as a test ends, while its route
// handler is still reading the server's answer.
test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

const SELF = "プラスにすると、上限を増やせます";
const HOST = "ホストがプラスにすると、上限が増えます";
const REASON = "容量の上限に達しています";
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
        message: REASON,
        data: { planLimit: "storage", upgrade },
      },
    }),
  );
}
// Answers a procedure as the server does when a plan limit refuses it.
async function refuse(
  page: Page,
  procedure: string,
  upgrade: PlanLimitErrorData["upgrade"] = "self",
) {
  await page.route(`**/api/rpc/${procedure}`, (route) =>
    route.fulfill({
      status: 403,
      json: {
        json: {
          defined: false,
          code: "FORBIDDEN",
          status: 403,
          message: REASON,
          data: { planLimit: "projects", upgrade },
        },
      },
    }),
  );
}
// toBeVisible also passes for a covered element, so this asks the page what is
// drawn over the message. A page behind a modal dialog never answers with its
// own elements, so it also proves that the message is in the front dialog.
async function expectOnTop(message: Locator) {
  await expect(message).toHaveCount(1);
  await expect(message).toBeInViewport({ ratio: 1 });
  await expect
    .poll(() =>
      message.evaluate((el) => {
        const { left, right, top, bottom } = el.getBoundingClientRect();
        const x = [left + 14, (left + right) / 2, right - 14];
        const y = [top + 6, (top + bottom) / 2, bottom - 6];
        return x.every((a) =>
          y.every((b) => el.contains(document.elementFromPoint(a, b))),
        );
      }),
    )
    .toBe(true);
}
const expectReasonOnTop = (scope: Locator, reason = REASON) =>
  expectOnTop(scope.getByRole("alert").filter({ hasText: reason }));
const appToast = (page: Page) =>
  page.locator("[data-sonner-toast]").filter({ hasText: REASON });
// Asked at once, because a toast goes away by itself.
async function expectNoAppToast(page: Page) {
  expect(await appToast(page).count()).toBe(0);
}
async function attach(page: Page) {
  await page
    .locator(".task-dialog input[type=file], .composer input[type=file]")
    .setInputFiles({
      name: "sample.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.7"),
    });
}
async function attachToNewTask(page: Page) {
  await page
    .getByRole("button", { name: "タスクを追加", exact: true })
    .first()
    .click();
  await attach(page);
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
  await expect(
    settings.getByText("月 ¥480 ／ 年 ¥4,800（税込）", { exact: true }),
  ).toBeVisible();
  await expect(settings.getByRole("link")).toHaveText([
    "プラスにする",
    "利用規約",
    "プライバシーポリシー",
    "特定商取引法に基づく表記",
  ]);
  await expect(settings.getByRole("button")).toHaveText(["", "設定に戻る"]);
  await expect(page.getByText(SELF, { exact: true })).toHaveCount(0);
  // Closing the plan screen returns to the project with its input.
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  await expect(
    project.getByLabel("プロジェクト名", { exact: true }),
  ).toHaveValue("4つ目のプロジェクト");
  await expect(project.locator(":focus")).toHaveCount(1);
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
  await page.clock.setFixedTime("2027-01-18T00:00:00.000Z");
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
  await expect(
    dialog.getByText("1つのプロジェクトに作れるのは100件までです"),
  ).toBeVisible();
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

test("offline the plan screen shows the error, and the retry works later", async ({
  page,
}) => {
  await login(page);
  const dialog = await openSettings(page);
  await page.context().setOffline(true);
  await dialog.getByRole("button", { name: "プラン", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "プランを読み込めませんでした。",
  );
  await expect(dialog.getByText("読み込み中…", { exact: true })).toHaveCount(0);
  const retry = dialog.getByRole("button", {
    name: "再読み込み",
    exact: true,
  });
  await retry.click();
  await expect(retry).toBeEnabled();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await page.context().setOffline(false);
  await expect(dialog.getByText("3 / 3", { exact: true })).toBeVisible();
});

test("a plan screen that cannot be read again says that it is not up to date", async ({
  page,
}) => {
  await login(page);
  const dialog = await openSettings(page);
  const row = dialog.getByRole("button", { name: "プラン", exact: true });
  await row.click();
  await expect(dialog.getByText("3 / 3", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await dialog.getByRole("button", { name: "設定に戻る", exact: true }).click();
  await page.context().setOffline(true);
  await row.click();
  await expect(dialog.getByRole("alert")).toContainText(
    "最新の情報を読み込めませんでした。前に読み込んだ内容を表示しています。",
  );
  await expect(dialog.getByText("3 / 3", { exact: true })).toBeVisible();
  await page.context().setOffline(false);
  await expect(dialog.getByRole("alert")).toHaveCount(0);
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
    const dialog = page.locator("dialog.task-dialog");
    await expectReasonOnTop(dialog);
    await expectNoAppToast(page);
    for (const option of [SELF, HOST])
      await expect(page.getByText(option, { exact: true })).toHaveCount(
        option === text ? 1 : 0,
      );
    await expect(planButton(page)).toHaveCount(upgrade === "self" ? 1 : 0);
    await shot(page, `prompt-upload-${upgrade}-1440-light`);
    // The next attempt clears the message, whatever comes of it.
    await page.unroute("**/api/files/project-*");
    await page.route("**/api/files/project-*", (route) =>
      route.fulfill({ status: 500, json: { message: "別のエラー" } }),
    );
    await attach(page);
    await expect(
      page.locator("[data-sonner-toast]").filter({ hasText: "別のエラー" }),
    ).toHaveCount(1);
    await expect(dialog.getByRole("alert")).toHaveCount(0);
  });

for (const upgrade of ["self", "host", "none"] as const)
  test(`a refused invitation link shows its message for ${upgrade}`, async ({
    page,
  }) => {
    await refuse(page, "invitations/accept", upgrade);
    await login(page, "/#invite=fixture-token");
    const dialog = page.getByRole("dialog", {
      name: "プロジェクトへの招待",
      exact: true,
    });
    const join = dialog.getByRole("button", {
      name: "プロジェクトに参加",
      exact: true,
    });
    await join.click();
    await expectReasonOnTop(dialog);
    await expectNoAppToast(page);
    await shot(page, `prompt-invitation-${upgrade}-1440-light`);
    await page.unroute("**/api/rpc/invitations/accept");
    await join.click();
    // The made-up token is refused for another reason: today's toast.
    await expect(
      page.locator('[data-sonner-toast][data-type="error"]'),
    ).toHaveCount(1);
    await expect(dialog.getByRole("alert")).toHaveCount(0);
  });

test("a refusal that arrives after its dialog closed is still shown", async ({
  page,
}) => {
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await refuse(page, "invitations/accept", "none");
  await page.route("**/api/rpc/invitations/accept", async (route) => {
    await held;
    await route.fallback();
  });
  await login(page, "/#invite=fixture-token");
  const dialog = page.getByRole("dialog", {
    name: "プロジェクトへの招待",
    exact: true,
  });
  await dialog
    .getByRole("button", { name: "プロジェクトに参加", exact: true })
    .click();
  await dialog.getByRole("button", { name: "閉じる", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  answer();
  await expect(appToast(page)).toHaveCount(1);
});

// Refuses the next save of the layout, but only once `answer` is called.
async function holdLayoutRefusal(
  page: Page,
  upgrade: PlanLimitErrorData["upgrade"],
) {
  let answer = () => {};
  const held = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await refuse(page, "layout/save", upgrade);
  await page.route("**/api/rpc/layout/save", async (route) => {
    await held;
    await route.fallback();
  });
  return answer;
}
const LAYOUT_CHANGES: Record<string, (page: Page) => Promise<unknown>> = {
  "outside any dialog": (page) =>
    page.locator(".view-resize-handle.resize-right").first().press("ArrowLeft"),
  "in a dialog closed since": async (page) => {
    const settings = await openSettings(page, "completed");
    await settings.getByRole("combobox").selectOption("immediate");
    await page.keyboard.press("Escape");
    await expect(settings).toHaveCount(0);
  },
};
for (const [place, change] of Object.entries(LAYOUT_CHANGES)) {
  for (const upgrade of ["self", "none"] as const)
    test(`a layout change made ${place} shows its refusal in the dialog open by then, for ${upgrade}`, async ({
      page,
    }) => {
      const answer = await holdLayoutRefusal(page, upgrade);
      await login(page);
      const sent = page.waitForRequest("**/api/rpc/layout/save");
      await change(page);
      await sent;
      await page
        .getByRole("button", { name: "タスクを追加", exact: true })
        .first()
        .click();
      const dialog = page.locator("dialog.task-dialog");
      await expect(dialog).toBeVisible();
      answer();
      // The dialog itself knows nothing of the layout.
      await expectOnTop(dialog.locator("[data-sonner-toast] [data-title]"));
      await expect(appToast(page)).toHaveCount(1);
      await expect(dialog.getByText(REASON, { exact: true })).toBeVisible();
      await expect(dialog.getByText(SELF, { exact: true })).toHaveCount(
        upgrade === "self" ? 1 : 0,
      );
      await expect(planButton(dialog)).toHaveCount(upgrade === "self" ? 1 : 0);
      await shot(
        page,
        `reason-layout-${place.replaceAll(" ", "-")}-${upgrade}-1440-light`,
      );
    });

  test(`a layout change made ${place} shows its refusal on the page`, async ({
    page,
  }) => {
    const answer = await holdLayoutRefusal(page, "none");
    await login(page);
    const sent = page.waitForRequest("**/api/rpc/layout/save");
    await change(page);
    await sent;
    answer();
    await expect(
      page.locator('[data-sonner-toast][data-type="error"]'),
    ).toHaveText(REASON);
  });
}

// Every other action on the Web that a plan limit can refuse. Each returns
// where its message has to be; the tests above cover the remaining ones.
const REFUSALS: Record<string, (page: Page) => Promise<Locator>> = {
  "sending an invitation": async (page) => {
    await refuse(page, "invitations/create");
    await login(page, "/?project=project-web");
    await page
      .getByRole("button", { name: "プロジェクトの設定", exact: true })
      .click();
    const dialog = page.locator("dialog[open]");
    await dialog
      .getByLabel("招待するメールアドレス", { exact: true })
      .fill("new@example.test");
    await dialog
      .getByRole("button", { name: "招待メールを送信", exact: true })
      .click();
    return dialog;
  },
  "accepting a received invitation": async (page) => {
    await refuse(page, "invitations/acceptReceived");
    await page.route("**/api/rpc/invitations/received", (route) =>
      route.fulfill({
        json: {
          json: {
            invitations: Array.from({ length: 12 }, (_, index) => ({
              id: `invitation-${index}`,
              projectName: `招待 ${index}`,
              inviter: null,
            })),
          },
        },
      }),
    );
    await login(page);
    const settings = await openSettings(page);
    await settings
      .getByRole("button", { name: "ともだちリスト", exact: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "ともだちリスト",
      exact: true,
    });
    // The last one is far below the place of the message.
    await dialog
      .getByRole("button", { name: "参加する", exact: true })
      .last()
      .click();
    return dialog;
  },
  "a recurring task": async (page) => {
    await refuse(page, "tasks/create");
    await login(page, "/?project=project-web");
    await page
      .getByRole("button", { name: "タスクを追加", exact: true })
      .first()
      .click();
    const dialog = page.locator("dialog.task-dialog");
    await dialog.getByLabel("タスク名", { exact: true }).fill("毎週の確認");
    await dialog
      .getByRole("button", { name: "タスクを作成", exact: true })
      .click();
    return dialog;
  },
  "turning a memo into a task": async (page) => {
    await refuse(page, "notes/convert");
    await login(page, "/?tab=notes");
    await page.getByRole("button", { name: "メモを追加", exact: true }).click();
    await page
      .getByLabel("メモのタイトル", { exact: true })
      .fill(`上限のメモ ${crypto.randomUUID()}`);
    await page.getByRole("button", { name: "メモを保存", exact: true }).click();
    await expect(
      page.getByLabel("メモのタイトル", { exact: true }),
    ).toHaveCount(0);
    await page
      .getByText(/^上限のメモ/)
      .first()
      .click();
    await page
      .getByRole("button", { name: "タスクに変換", exact: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "メモからタスクを作成",
      exact: true,
    });
    await dialog
      .getByRole("button", { name: "タスクを作成", exact: true })
      .click();
    return dialog;
  },
  "moving a task to another project": async (page) => {
    await refuse(page, "tasks/update");
    await login(page, "/?project=project-web");
    await page.locator(".task-open-surface").first().click();
    const dialog = page.locator("dialog.task-dialog");
    const project = dialog.getByLabel("プロジェクト", { exact: true });
    await project.selectOption({ index: 1 });
    await expect(dialog.locator(".task-move-note")).toBeVisible();
    await dialog
      .getByRole("button", { name: "変更を保存", exact: true })
      .click();
    return dialog;
  },
  "an upload in the chat": async (page) => {
    await refuseUploads(page, "self");
    await login(page, "/?project=project-web&tab=chat");
    await openChatComposer(page);
    await attach(page);
    return page.locator(".composer");
  },
  "adding a view": async (page) => {
    await refuse(page, "layout/save");
    // Room for one more here, while another device has just used it.
    await page.route("**/api/rpc/snapshot", async (route) => {
      const body = (await (await route.fetch()).json()) as { json: Snapshot };
      body.json.layout.views = body.json.layout.views.slice(0, 3);
      await route.fulfill({ json: body });
    });
    await login(page);
    await page
      .getByRole("button", { name: "ビューを追加", exact: true })
      .click();
    await page
      .locator(".view-add-menu")
      .getByRole("button", { name: "一覧", exact: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "ビューの設定",
      exact: true,
    });
    await dialog
      .getByRole("button", { name: "設定を保存", exact: true })
      .click();
    return dialog;
  },
  // Saving any part of a layout sends its views, so these can be refused when
  // another device has just removed one from a layout over the limit.
  "saving the summary cards": async (page) => {
    await refuse(page, "layout/save");
    await login(page);
    await page
      .getByRole("button", { name: "表示するカード", exact: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "表示するカード",
      exact: true,
    });
    await dialog.getByRole("button", { name: "保存する", exact: true }).click();
    return dialog;
  },
  "saving a display setting": async (page) => {
    await refuse(page, "layout/save");
    await login(page);
    const dialog = await openSettings(page, "completed");
    await dialog.getByRole("combobox").selectOption("immediate");
    return dialog;
  },
  // The plan ran out after the screen was read.
  "turning the calendar sync on": async (page) => {
    await page.route("**/api/rpc/googleCalendar/status", async (route) => {
      const answer = await route.fetch();
      const { json } = (await answer.json()) as { json: GoogleCalendarStatus };
      await route.fulfill({
        json: {
          json: {
            ...json,
            available: true,
            authorized: true,
            planAllowed: true,
          },
        },
      });
    });
    await refuse(page, "googleCalendar/save");
    await login(page);
    const dialog = await openSettings(page);
    await dialog
      .getByRole("button", { name: "Googleカレンダー連携", exact: true })
      .click();
    await dialog.getByLabel("自動同期をONにする").check();
    await dialog
      .getByRole("button", { name: "設定を保存", exact: true })
      .click();
    return dialog;
  },
};
for (const [action, run] of Object.entries(REFUSALS))
  for (const width of [1440, 390])
    test(`${action}: the reason is on top at ${width}`, async ({ page }) => {
      if (width === 390) await page.setViewportSize({ width, height: 844 });
      const scope = await run(page);
      await expect(page.getByText(SELF, { exact: true })).toHaveCount(1);
      await expectReasonOnTop(scope);
      await expectNoAppToast(page);
      await shot(page, `reason-${action.replaceAll(" ", "-")}-${width}-light`);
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
      const project = await createProject(page);
      await expect(planButton(page)).toBeInViewport({ ratio: 1 });
      await expectReasonOnTop(
        project,
        "ホストになれるプロジェクトは3つまでです",
      );
      await shot(page, `prompt-${width}-${theme}`);
    });
