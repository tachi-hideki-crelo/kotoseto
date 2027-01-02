import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import {
  DEFAULT_LAYOUT,
  type Layout,
  tokyoDate,
  viewSelections,
} from "../packages/shared/src/index";

function client(): AppRouterClient {
  return createORPCClient(
    new RPCLink({
      url: `${test.info().project.use.baseURL}/api/rpc`,
      fetch: (request, init) => {
        const input = new Request(request, init);
        input.headers.set("Cookie", "taskroom_dev=demo-owner");
        return fetch(input);
      },
    }),
  );
}
let original: Layout, projectA: string, projectB: string, nameA: string;
let taskIds: string[];
const date = tokyoDate();
async function saveLayout(layout: Layout) {
  const snapshot = await client().snapshot();
  await client().layout.save({
    workspaceId: "workspace-main",
    version: snapshot.layoutVersion,
    layout: {
      ...layout,
      views: layout.views.map((view) => ({ ...view, ...viewSelections(view) })),
    },
    operationId: crypto.randomUUID(),
  });
}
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
    page.getByRole("button", {
      name: "すべてのタスクの詳細を見る",
      exact: true,
    }),
  ).toBeVisible();
}
async function addView(page: Page, title: string) {
  await page.getByRole("button", { name: "ビューを追加", exact: true }).click();
  await page
    .locator(".view-add-menu")
    .getByRole("button", { name: "一覧", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "ビューの設定",
    exact: true,
  });
  await dialog.getByLabel("ビューの名前", { exact: true }).fill(title);
  return dialog;
}
async function openNavigation(page: Page) {
  const menu = page.getByRole("button", {
    name: "メニューを開く",
    exact: true,
  });
  if (await menu.isVisible()) await menu.click();
}
async function expectFilterControls(dialog: Locator, locked?: string) {
  const labels = [
    "プロジェクト",
    "カテゴリ",
    "ステータス",
    "担当者",
    "優先度",
    "期限の範囲",
  ];
  await expect(dialog.locator(".multi-select > legend")).toHaveText(labels);
  for (const label of labels) {
    const group = dialog.getByRole("group", { name: label, exact: true });
    await expect(group).toBeVisible();
    const controls = await group.locator("button, input").all();
    expect(controls.length).toBeGreaterThan(1);
    for (const control of controls) {
      if (label === locked) await expect(control).toBeDisabled();
      else await expect(control).toBeEnabled();
    }
    await expect(group).toHaveCSS("opacity", label === locked ? "0.45" : "1");
  }
}
test.beforeEach(async () => {
  original = (await client().snapshot()).layout;
  taskIds = [];
  nameA = `範囲確認 ${crypto.randomUUID().slice(0, 8)}`;
  projectA = (
    await client().projects.create({
      workspaceId: "workspace-main",
      name: nameA,
      color: "#6686b0",
      operationId: crypto.randomUUID(),
    })
  ).id;
  projectB = (
    await client().projects.create({
      workspaceId: "workspace-main",
      name: `別の範囲 ${crypto.randomUUID().slice(0, 8)}`,
      color: "#c27b61",
      operationId: crypto.randomUUID(),
    })
  ).id;
  for (const task of [
    {
      projectId: projectA,
      title: "表示対象の自分のタスク",
      assigneeId: "demo-owner",
    },
    {
      projectId: projectA,
      title: "表示対象の未割り当てタスク",
      assigneeId: null,
    },
    { projectId: projectB, title: "別プロジェクトのタスク", assigneeId: null },
  ]) {
    taskIds.push(
      (
        await client().tasks.create({
          ...task,
          description: "",
          status: "todo",
          priority: "high",
          dueDate: date,
          dueAt: null,
          attachmentIds: [],
          operationId: crypto.randomUUID(),
        })
      ).id,
    );
  }
  await saveLayout({ ...DEFAULT_LAYOUT, theme: "light" });
});
test.afterEach(async () => {
  for (const id of taskIds) {
    const { task } = await client().tasks.get({ id });
    await client().tasks.delete({
      id,
      version: task.version,
      operationId: crypto.randomUUID(),
    });
  }
  await saveLayout(original);
});

for (const width of [1440, 390]) {
  test(`My Tasks keeps assignee disabled on edit and add while preserving Home filters at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1000 });
    await saveLayout({
      ...DEFAULT_LAYOUT,
      theme: "light",
      views: DEFAULT_LAYOUT.views.map((view) => ({
        ...view,
        projectIds: [projectA],
        assignees: ["unassigned"],
      })),
    });
    await login(page);
    await page
      .getByRole("button", { name: "タスク一覧の表示設定", exact: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "ビューの設定",
      exact: true,
    });
    await expectFilterControls(dialog);
    await expect(
      dialog.getByRole("checkbox", { name: "未割り当て", exact: true }),
    ).toBeChecked();
    await dialog.getByRole("button", { name: "閉じる", exact: true }).click();
    await openNavigation(page);
    await page.getByRole("button", { name: /^自分のタスク/ }).click();
    const list = page.getByRole("region", { name: "タスク一覧", exact: true });
    await expect(
      list.getByText("表示対象の自分のタスク", { exact: true }),
    ).toBeVisible();
    await expect(
      list.getByText("表示対象の未割り当てタスク", { exact: true }),
    ).toHaveCount(0);
    await page
      .getByRole("button", { name: "タスク一覧の表示設定", exact: true })
      .click();
    await expectFilterControls(dialog, "担当者");
    await expect(
      dialog.getByRole("checkbox", { name: "自分", exact: true }),
    ).toBeChecked();
    await expect(
      dialog.getByRole("checkbox", { name: "未割り当て", exact: true }),
    ).not.toBeChecked();
    await dialog
      .getByRole("button", { name: "設定を保存", exact: true })
      .click();
    await expect(dialog).toHaveCount(0);
    expect((await client().snapshot()).layout.views[0].assignees).toEqual([
      "unassigned",
    ]);
    const added = await addView(page, "自分用の追加ビュー");
    await expectFilterControls(added, "担当者");
    await expect(
      added.getByRole("checkbox", { name: "自分", exact: true }),
    ).toBeChecked();
    await added
      .getByRole("button", { name: "設定を保存", exact: true })
      .click();
    await expect(
      page
        .getByRole("region", { name: "自分用の追加ビュー", exact: true })
        .getByText("表示対象の自分のタスク", { exact: true }),
    ).toBeVisible();
    await openNavigation(page);
    await page.getByRole("button", { name: "ホーム", exact: true }).click();
    await expect(
      list.getByText("表示対象の未割り当てタスク", { exact: true }),
    ).toBeVisible();
    await expect(
      list.getByText("表示対象の自分のタスク", { exact: true }),
    ).toHaveCount(0);
  });

  test(`project views keep project disabled on edit and add with a different Home filter at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1000 });
    await saveLayout({
      ...DEFAULT_LAYOUT,
      theme: "light",
      views: DEFAULT_LAYOUT.views.map((view) => ({
        ...view,
        projectIds: [projectB],
      })),
    });
    await login(page);
    await openNavigation(page);
    await page
      .getByRole("navigation", { name: "プロジェクト", exact: true })
      .getByRole("button", { name: new RegExp(nameA) })
      .click();
    const list = page.getByRole("region", { name: "タスク一覧", exact: true });
    await expect(
      list.getByText("表示対象の自分のタスク", { exact: true }),
    ).toBeVisible();
    await expect(
      list.getByText("別プロジェクトのタスク", { exact: true }),
    ).toHaveCount(0);
    await page
      .getByRole("button", { name: "タスク一覧の表示設定", exact: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "ビューの設定",
      exact: true,
    });
    await expectFilterControls(dialog, "プロジェクト");
    await expect(
      dialog.getByRole("checkbox", { name: nameA, exact: true }),
    ).toBeChecked();
    await dialog
      .getByRole("button", { name: "設定を保存", exact: true })
      .click();
    await expect(dialog).toHaveCount(0);
    expect((await client().snapshot()).layout.views[0].projectIds).toEqual([
      projectB,
    ]);
    const added = await addView(page, "プロジェクト用の追加ビュー");
    await expectFilterControls(added, "プロジェクト");
    await expect(
      added.getByRole("checkbox", { name: nameA, exact: true }),
    ).toBeChecked();
    await added
      .getByRole("button", { name: "設定を保存", exact: true })
      .click();
    await expect(
      page
        .getByRole("region", {
          name: "プロジェクト用の追加ビュー",
          exact: true,
        })
        .getByText("表示対象の自分のタスク", { exact: true }),
    ).toBeVisible();
    await page
      .getByRole("region", { name: "カレンダー", exact: true })
      .getByRole("button", { name: `${date}のタスクを見る`, exact: true })
      .click();
    const day = page.getByRole("dialog");
    await expect(
      day.getByRole("button", {
        name: "表示対象の自分のタスクの詳細を開く",
        exact: true,
      }),
    ).toBeVisible();
    await expect(
      day.getByRole("button", {
        name: "別プロジェクトのタスクの詳細を開く",
        exact: true,
      }),
    ).toHaveCount(0);
    await day.getByRole("button", { name: "閉じる", exact: true }).click();
    await openNavigation(page);
    await page.getByRole("button", { name: "ホーム", exact: true }).click();
    await expect(
      list.getByText("別プロジェクトのタスク", { exact: true }),
    ).toBeVisible();
    await expect(
      list.getByText("表示対象の自分のタスク", { exact: true }),
    ).toHaveCount(0);
  });
}
