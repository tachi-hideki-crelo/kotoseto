import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { expect, type Page, test } from "@playwright/test";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import {
  type CompletedTaskVisibility,
  DEFAULT_LAYOUT,
  type Layout,
  tokyoDate,
} from "../packages/shared/src/index";
import {
  openSettings as openSettingsMenu,
  settingsSection,
} from "./settings-helper";

const screenshots = "output/completed-task-visibility/2026-10-10";
function client(user = "demo-owner"): AppRouterClient {
  return createORPCClient(
    new RPCLink({
      url: `${test.info().project.use.baseURL}/api/rpc`,
      fetch: (request, init) => {
        const input = new Request(request, init);
        input.headers.set("Cookie", `taskroom_dev=${user}`);
        return fetch(input);
      },
    }),
  );
}

async function saveLayout(layout: Layout, user = "demo-owner") {
  const api = client(user);
  const snapshot = await api.snapshot();
  await api.layout.save({
    workspaceId: "workspace-main",
    layout,
    version: snapshot.layoutVersion,
    operationId: crypto.randomUUID(),
  });
}
let originalLayout: Layout;
test.beforeEach(async () => {
  originalLayout = (await client().snapshot()).layout;
  await saveLayout({ ...DEFAULT_LAYOUT, theme: "light" });
});
test.afterEach(async () => {
  await saveLayout(originalLayout);
});

async function setup() {
  const api = client();
  const project = await api.projects.create({
    workspaceId: "workspace-main",
    name: "完了タスクの表示確認",
    description: "完了したタスクの個人表示を確認します。",
    color: "#9580cf",
    operationId: crypto.randomUUID(),
  });
  const fields = {
    projectId: project.id,
    description: "表示を戻すと、また確認できます。",
    status: "todo" as const,
    priority: "medium" as const,
    assigneeId: "demo-owner",
    dueDate: tokyoDate(),
    dueAt: null,
    attachmentIds: [],
  };
  const pendingTitle = "これから進めるタスク";
  const completedTitle = "完了した確認用タスク";
  const pending = await api.tasks.create({
    ...fields,
    title: pendingTitle,
    operationId: crypto.randomUUID(),
  });
  const completed = await api.tasks.create({
    ...fields,
    title: completedTitle,
    status: "done",
    operationId: crypto.randomUUID(),
  });
  return { api, project, pending, completed, pendingTitle, completedTitle };
}

async function login(page: Page, projectId: string, user = "demo-owner") {
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: user,
      url: test.info().project.use.baseURL ?? "http://127.0.0.1:8788",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.goto(`/?project=${projectId}`);
  await expect(page.locator(".view-list")).toBeVisible();
}

async function openSettings(page: Page) {
  return openSettingsMenu(page, "completed");
}

async function choose(page: Page, policy: CompletedTaskVisibility) {
  const dialog = await openSettings(page);
  const select = dialog.getByLabel("完了したタスクの表示", { exact: true });
  await expect(select).toHaveAccessibleDescription(
    /カレンダーには適用されません/,
  );
  await select.selectOption(policy);
  await expect(select).toHaveValue(policy);
  await expect(select).toBeEnabled();
  await expect
    .poll(
      async () => (await client().snapshot()).layout.completedTaskVisibility,
    )
    .toBe(policy);
  await dialog.getByRole("button", { name: "閉じる", exact: true }).click();
}

function taskRow(page: Page, title: string) {
  return page.locator(".view-list .task-row").filter({ hasText: title });
}

test("settings close on backdrop clicks and finish saving after dismissal", async ({
  page,
}) => {
  const { project } = await setup();
  await login(page, project.id);
  const dialog = await openSettings(page);
  await dialog.getByRole("heading", { name: "設定", exact: true }).click();
  await expect(dialog).toBeVisible();
  const bounds = await dialog.boundingBox();
  if (!bounds) throw new Error("Settings is not visible");
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 40);
  await page.mouse.down();
  await page.mouse.move(4, 4);
  await page.mouse.up();
  await expect(dialog).toBeVisible();
  await page.mouse.move(4, 4);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + 40);
  await page.mouse.up();
  await expect(dialog).toBeVisible();
  await settingsSection(dialog, "theme");
  await dialog.getByLabel("表示テーマ", { exact: true }).selectOption("dark");
  await expect(dialog.getByLabel("表示テーマ")).toBeEnabled();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect
    .poll(async () => (await client().snapshot()).layout.theme)
    .toBe("dark");
  await page.screenshot({
    path: `${screenshots}/backdrop-desktop-before.png`,
    animations: "disabled",
  });

  let releaseSave = () => {};
  const saving = new Promise<void>((resolve) => {
    releaseSave = resolve;
  });
  await page.route("**/api/rpc/layout/save", async (route) => {
    await saving;
    await route.continue();
  });
  try {
    await settingsSection(dialog, "completed");
    const request = page.waitForRequest("**/api/rpc/layout/save");
    await dialog.getByLabel("完了したタスクの表示").selectOption("7_days");
    await request;
    await page.mouse.click(4, 4);
    await expect(dialog).toHaveCount(0);
    expect(new URL(page.url()).searchParams.get("project")).toBe(project.id);
    releaseSave();
    await expect
      .poll(
        async () => (await client().snapshot()).layout.completedTaskVisibility,
      )
      .toBe("7_days");
    const reopened = await openSettings(page);
    await expect(reopened.getByLabel("完了したタスクの表示")).toHaveValue(
      "7_days",
    );
    await expect(reopened.getByLabel("完了したタスクの表示")).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect(reopened).toHaveCount(0);
  } finally {
    releaseSave();
    await page.unroute("**/api/rpc/layout/save");
  }
  await page.reload();
  const restored = await openSettings(page);
  await settingsSection(restored, "theme");
  await expect(restored.getByLabel("表示テーマ")).toHaveValue("dark");
  await settingsSection(restored, "completed");
  await expect(restored.getByLabel("完了したタスクの表示")).toHaveValue(
    "7_days",
  );
  await restored.getByRole("button", { name: "閉じる", exact: true }).click();
  await expect(restored).toHaveCount(0);
  await page.screenshot({
    path: `${screenshots}/backdrop-desktop-after.png`,
    animations: "disabled",
  });
});

test("settings stay open on inside touches and dismiss on outside taps on phones", async ({
  browser,
}) => {
  const { project } = await setup();
  const context = await browser.newContext({
    hasTouch: true,
    viewport: { width: 390, height: 844 },
    colorScheme: "light",
  });
  const page = await context.newPage();
  try {
    await login(page, project.id);
    const dialog = await openSettings(page);
    const bounds = await dialog.boundingBox();
    if (!bounds) throw new Error("Settings dialog is not visible");
    await page.touchscreen.tap(bounds.x + bounds.width / 2, bounds.y + 40);
    await expect(dialog).toBeVisible();
    await dialog.getByLabel("完了したタスクの表示").selectOption("1_month");
    await expect(dialog.getByLabel("完了したタスクの表示")).toBeEnabled();
    await page.screenshot({
      path: `${screenshots}/backdrop-mobile-before.png`,
      animations: "disabled",
    });
    await page.touchscreen.tap(4, 4);
    await expect(dialog).toHaveCount(0);
    expect(new URL(page.url()).searchParams.get("project")).toBe(project.id);
    const reopened = await openSettings(page);
    await expect(reopened.getByLabel("完了したタスクの表示")).toHaveValue(
      "1_month",
    );
    await page.touchscreen.tap(4, 4);
    await expect(reopened).toHaveCount(0);
    await page.screenshot({
      path: `${screenshots}/backdrop-mobile-after.png`,
      animations: "disabled",
    });
  } finally {
    await context.close();
  }
});

test("the personal choice persists on every view and device while other members keep their tasks", async ({
  page,
  browser,
}) => {
  const { api, project, completed, completedTitle, pendingTitle } =
    await setup();
  const invitation = await api.invitations.create({
    projectId: project.id,
    email: "member@example.test",
    operationId: crypto.randomUUID(),
  });
  await client("demo-member").invitations.accept({
    token: new URL(invitation.url).hash.slice("#invite=".length),
    operationId: crypto.randomUUID(),
  });
  await saveLayout({
    ...DEFAULT_LAYOUT,
    theme: "light",
  });
  const originalTask = (await api.tasks.get({ id: completed.id })).task;
  await login(page, project.id);
  await expect(taskRow(page, completedTitle)).toHaveCount(1);
  await expect(
    page.locator(".fc-event-title").filter({ hasText: completedTitle }),
  ).toHaveCount(1);
  await choose(page, "immediate");
  for (const type of ["list", "board"])
    await expect(
      page.locator(`.view-${type}`).getByText(completedTitle, { exact: true }),
    ).toHaveCount(0);
  // Calendars keep completed tasks on their dates regardless of the setting.
  await expect(
    page.locator(".fc-event-title").filter({ hasText: completedTitle }),
  ).toHaveCount(1);
  await expect(taskRow(page, pendingTitle)).toHaveCount(1);
  await expect(page.locator(".overview-all strong")).toHaveText("2");
  await expect(page.locator(".overview-completed strong")).toHaveText("1");
  await expect(page.locator(".overview-todo strong")).toHaveText("1");
  await expect(page.locator(".overview-in_progress strong")).toHaveText("0");
  await page.reload();
  await expect(taskRow(page, completedTitle)).toHaveCount(0);
  const anotherContext = await browser.newContext();
  const memberContext = await browser.newContext();
  try {
    const anotherDevice = await anotherContext.newPage();
    const member = await memberContext.newPage();
    await login(anotherDevice, project.id);
    await expect(taskRow(anotherDevice, completedTitle)).toHaveCount(0);
    await login(member, project.id, "demo-member");
    await expect(taskRow(member, completedTitle)).toHaveCount(1);
    expect((await api.tasks.get({ id: completed.id })).task).toEqual(
      originalTask,
    );
    await choose(page, "keep");
    for (const type of ["list", "board", "calendar"])
      await expect(
        page
          .locator(`.view-${type}`)
          .getByText(completedTitle, { exact: true }),
      ).toHaveCount(1);
    await expect(taskRow(anotherDevice, completedTitle)).toHaveCount(1);
    await page.screenshot({
      path: `${screenshots}/desktop-restored.png`,
      fullPage: true,
    });
  } finally {
    await anotherContext.close();
    await memberContext.close();
  }
});

test("a task disappears when completed and reappears when reopened or the setting is restored", async ({
  page,
}) => {
  const { api, project, pending, pendingTitle } = await setup();
  await login(page, project.id);
  await choose(page, "immediate");
  await taskRow(page, pendingTitle)
    .getByRole("button", { name: `${pendingTitle}を完了にする`, exact: true })
    .click();
  await expect(taskRow(page, pendingTitle)).toHaveCount(0);
  const done = (await api.tasks.get({ id: pending.id })).task;
  expect(done.status).toBe("done");
  expect(done.completedAt).not.toBeNull();
  await choose(page, "keep");
  await expect(taskRow(page, pendingTitle)).toHaveCount(1);
  await taskRow(page, pendingTitle)
    .getByRole("button", { name: `${pendingTitle}を未着手に戻す`, exact: true })
    .click();
  await expect(taskRow(page, pendingTitle)).not.toHaveClass(/task-done/);
  await choose(page, "immediate");
  await expect(taskRow(page, pendingTitle)).toHaveCount(1);
  expect((await api.tasks.get({ id: pending.id })).task.completedAt).toBeNull();
});

test("elapsed periods update automatically and longer policies restore younger completed tasks", async ({
  page,
}) => {
  const { api, project, completed, completedTitle, pendingTitle } =
    await setup();
  const completedAt = (await api.tasks.get({ id: completed.id })).task
    .completedAt;
  if (!completedAt)
    throw new Error("The completed task has no completion time");
  const start = Date.parse(completedAt);
  await page.clock.install({ time: new Date(start) });
  await login(page, project.id);
  await choose(page, "7_days");
  // The installed clock continues ticking between browser calls. Leave room for
  // those calls, then cross the boundary through the actual 30-second timer.
  await page.clock.setSystemTime(new Date(start + 7 * 86400000 - 30000));
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await expect(taskRow(page, completedTitle)).toHaveCount(1);
  await page.clock.runFor(60000);
  await expect(taskRow(page, completedTitle)).toHaveCount(0);
  await expect(taskRow(page, pendingTitle)).toHaveCount(1);
  await choose(page, "1_month");
  await expect(taskRow(page, completedTitle)).toHaveCount(1);
  await page.clock.setSystemTime(new Date(start + 32 * 86400000));
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await expect(taskRow(page, completedTitle)).toHaveCount(0);
  await choose(page, "3_months");
  await expect(taskRow(page, completedTitle)).toHaveCount(1);
  await page.clock.setSystemTime(new Date(start + 93 * 86400000));
  await page.evaluate(() =>
    document.dispatchEvent(new Event("visibilitychange")),
  );
  await expect(taskRow(page, completedTitle)).toHaveCount(0);
  await choose(page, "keep");
  await expect(taskRow(page, completedTitle)).toHaveCount(1);
});

test("settings fit mobile and dark themes, preserve saved choices on failure and apply offline", async ({
  page,
  context,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const { project, completedTitle } = await setup();
  await login(page, project.id);
  let dialog = await openSettings(page);
  await expect(dialog.getByLabel("完了したタスクの表示")).toHaveValue("keep");
  await expect(
    dialog.getByLabel("完了したタスクの表示").locator("option"),
  ).toHaveCount(5);
  await page.screenshot({ path: `${screenshots}/settings-desktop-light.png` });
  await dialog.getByRole("button", { name: "閉じる", exact: true }).click();
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 900 });
    dialog = await openSettings(page);
    expect(
      await dialog.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: `${screenshots}/settings-mobile-${width}.png`,
    });
    await dialog.getByRole("button", { name: "閉じる", exact: true }).click();
  }
  dialog = await openSettings(page);
  await settingsSection(dialog, "theme");
  await dialog.getByLabel("表示テーマ", { exact: true }).selectOption("dark");
  await expect(dialog.getByLabel("表示テーマ")).toBeEnabled();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page.screenshot({ path: `${screenshots}/settings-mobile-dark.png` });
  await page.route("**/api/rpc/layout/save", (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: '{"message":"Local test failure"}',
    }),
  );
  await settingsSection(dialog, "completed");
  await dialog.getByLabel("完了したタスクの表示").selectOption("immediate");
  await expect(dialog.getByRole("alert")).toContainText("保存できませんでした");
  await expect(dialog.getByLabel("完了したタスクの表示")).toHaveValue("keep");
  await expect(taskRow(page, completedTitle)).toHaveCount(1);
  expect((await client().snapshot()).layout.completedTaskVisibility).toBe(
    "keep",
  );
  await page.unroute("**/api/rpc/layout/save");
  await settingsSection(dialog, "completed");
  await dialog.getByLabel("完了したタスクの表示").selectOption("immediate");
  await expect(dialog.getByLabel("完了したタスクの表示")).toHaveValue(
    "immediate",
  );
  await expect(dialog.getByLabel("完了したタスクの表示")).toBeEnabled();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await dialog.getByRole("button", { name: "閉じる", exact: true }).click();
  await expect(taskRow(page, completedTitle)).toHaveCount(0);
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true));
  await page.reload();
  await expect
    .poll(() => page.evaluate(() => !!navigator.serviceWorker.controller))
    .toBe(true);
  await expect(taskRow(page, completedTitle)).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(() => !!localStorage.getItem("taskroom-active-user")),
    )
    .toBe(true);
  await context.setOffline(true);
  await expect(page.locator(".offline-banner")).toBeVisible();
  dialog = await openSettings(page);
  await expect(dialog.getByLabel("完了したタスクの表示")).toBeDisabled();
  await expect(dialog.getByLabel("完了したタスクの表示")).toHaveValue(
    "immediate",
  );
  await expect(taskRow(page, completedTitle)).toHaveCount(0);
  await dialog.getByRole("button", { name: "閉じる", exact: true }).click();
  await page.reload();
  await expect(page.locator(".offline-banner")).toBeVisible();
  await expect(taskRow(page, completedTitle)).toHaveCount(0);
  dialog = await openSettings(page);
  await expect(dialog.getByLabel("完了したタスクの表示")).toHaveValue(
    "immediate",
  );
  await expect(dialog.getByLabel("完了したタスクの表示")).toBeDisabled();
  await context.setOffline(false);
  expect(errors).toEqual([]);
});
