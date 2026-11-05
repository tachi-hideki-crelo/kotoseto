import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { expect, type Page, test } from "@playwright/test";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import {
  DEFAULT_LAYOUT,
  type Layout,
  tokyoDate,
} from "../packages/shared/src/index";

const date = tokyoDate();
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
let projectId: string;
let layout: Layout;
let created: string[];
async function login(page: Page, user = "demo-owner") {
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
  await expect(
    page.getByRole("button", { name: "プロジェクトの設定", exact: true }),
  ).toBeVisible();
}
async function create(title: string, status: "todo" | "done" = "todo") {
  const { id } = await client().tasks.create({
    title,
    status,
    projectId,
    dueDate: date,
    operationId: crypto.randomUUID(),
  });
  created.push(id);
  return id;
}
async function projectPreference(enabled: boolean, user = "demo-owner") {
  const api = client(user);
  const setting = await api.notifications.completionProject({ projectId });
  await api.notifications.saveCompletionProject({
    projectId,
    enabled,
    version: setting.version,
    operationId: crypto.randomUUID(),
  });
}
test.beforeEach(async () => {
  const api = client();
  const snapshot = await api.snapshot({ summaryCardsVersion: 2 });
  layout = snapshot.layout;
  created = [];
  projectId = (
    await api.projects.create({
      name: `通知 UI ${crypto.randomUUID().slice(0, 8)}`,
      workspaceId: "workspace-main",
      color: "#8b74c8",
      operationId: crypto.randomUUID(),
    })
  ).id;
  const invite = await api.invitations.create({
    projectId,
    email: "member@example.test",
    operationId: crypto.randomUUID(),
  });
  await client("demo-member").invitations.accept({
    token: new URL(invite.url).hash.slice("#invite=".length),
    operationId: crypto.randomUUID(),
  });
  await api.layout.save({
    workspaceId: "workspace-main",
    version: snapshot.layoutVersion,
    layout: {
      ...DEFAULT_LAYOUT,
      theme: "light",
      completedTaskVisibility: "immediate",
    },
    summaryCardsVersion: 2,
    operationId: crypto.randomUUID(),
  });
});
test.afterEach(async () => {
  const api = client();
  const snapshot = await api.snapshot({ summaryCardsVersion: 2 });
  await api.layout.save({
    workspaceId: "workspace-main",
    version: snapshot.layoutVersion,
    layout,
    summaryCardsVersion: 2,
    operationId: crypto.randomUUID(),
  });
  await api.projects.delete({
    id: projectId,
    operationId: crypto.randomUUID(),
  });
});
test("calendar day keeps completed tasks despite the hide setting and shows a completion immediately", async ({
  page,
}) => {
  await create("完了済みのタスク", "done");
  await create("この日の未完了タスク");
  expect(
    (await client().snapshot({ summaryCardsVersion: 2 })).layout
      .completedTaskVisibility,
  ).toBe("immediate");
  await login(page);
  await page
    .getByRole("button", { name: `${date}のタスクを見る`, exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: /のタスク$/ });
  await expect(
    dialog.getByText("完了済みのタスク", { exact: true }),
  ).toBeVisible();
  await expect(
    dialog.getByText("この日の未完了タスク", { exact: true }),
  ).toBeVisible();
  await expect(
    dialog.getByText("カレンダー · 2件", { exact: true }),
  ).toBeVisible();
  await dialog
    .getByRole("button", {
      name: "この日の未完了タスクを完了にする",
      exact: true,
    })
    .click();
  await expect(
    dialog.getByRole("button", {
      name: "この日の未完了タスクを未着手に戻す",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    dialog.getByText("カレンダー · 2件", { exact: true }),
  ).toBeVisible();
  expect((await client().tasks.history({ projectId })).tasks).toHaveLength(2);
});
test("a calendar view filtered to open tasks updates its day count immediately after completion", async ({
  page,
}) => {
  await create("絞り込みで隠れる完了タスク", "done");
  await create("この日の未完了タスク");
  const api = client();
  const snapshot = await api.snapshot({ summaryCardsVersion: 2 });
  await api.layout.save({
    workspaceId: "workspace-main",
    version: snapshot.layoutVersion,
    layout: {
      ...snapshot.layout,
      views: [{ ...DEFAULT_LAYOUT.views[1], statuses: ["todo"] }],
    },
    summaryCardsVersion: 2,
    operationId: crypto.randomUUID(),
  });
  await login(page);
  await page
    .getByRole("button", { name: `${date}のタスクを見る`, exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: /のタスク$/ });
  await expect(
    dialog.getByText("絞り込みで隠れる完了タスク", { exact: true }),
  ).toHaveCount(0);
  await expect(
    dialog.getByText("カレンダー · 1件", { exact: true }),
  ).toBeVisible();
  await dialog
    .getByRole("button", {
      name: "この日の未完了タスクを完了にする",
      exact: true,
    })
    .click();
  await expect(
    dialog.getByText("この日の未完了タスク", { exact: true }),
  ).toHaveCount(0);
  await expect(
    dialog.getByText("カレンダー · 0件", { exact: true }),
  ).toBeVisible();
  await expect(
    dialog.getByText("この日のタスクはありません。", { exact: true }),
  ).toBeVisible();
});
test("personal project settings initialize task creation and task overrides survive project changes", async ({
  page,
}) => {
  await login(page);
  await page
    .getByRole("button", { name: "プロジェクトの設定", exact: true })
    .click();
  const project = page.getByRole("dialog", {
    name: "プロジェクトの設定",
    exact: true,
  });
  const setting = project.getByRole("checkbox", {
    name: "タスクの完了を通知する",
    exact: true,
  });
  await expect(setting).toBeEnabled();
  await setting.check();
  await expect(setting).toBeEnabled();
  await expect(setting).toBeChecked();
  await project.getByRole("button", { name: "閉じる", exact: true }).click();
  await page
    .getByRole("button", { name: "タスクを追加", exact: true })
    .first()
    .click();
  const task = page.getByRole("dialog", { name: "新しいタスク", exact: true });
  await expect(
    task.getByRole("checkbox", { name: "タスクの完了を通知する", exact: true }),
  ).toBeChecked();
  await task
    .getByRole("textbox", { name: "タスク名", exact: true })
    .fill("個別 OFF のタスク");
  await task
    .getByRole("checkbox", { name: "タスクの完了を通知する", exact: true })
    .uncheck();
  await task.getByRole("button", { name: "タスクを作成", exact: true }).click();
  await expect(task).toBeHidden();
  const id = (await client().snapshot()).tasks.find(
    (t) => t.title === "個別 OFF のタスク",
  )?.id;
  expect(id).toBeTruthy();
  if (!id) throw new Error("Created task missing");
  created.push(id);
  await projectPreference(false);
  await projectPreference(true);
  await page.reload();
  await page.getByText("個別 OFF のタスク", { exact: true }).first().click();
  const edit = page.getByRole("dialog", { name: "タスクの詳細", exact: true });
  await expect(
    edit.getByRole("checkbox", { name: "タスクの完了を通知する", exact: true }),
  ).toBeEnabled();
  await expect(
    edit.getByRole("checkbox", { name: "タスクの完了を通知する", exact: true }),
  ).not.toBeChecked();
  await expect(
    edit.getByText(/このタスクの通知を個別に設定しています/),
  ).toBeVisible();
  expect(
    await client("demo-member").notifications.completionTask({ taskId: id }),
  ).toMatchObject({ enabled: false, inherited: true });
});
test("invited members can configure their own completion notifications without host privileges", async ({
  page,
}) => {
  await login(page, "demo-member");
  await page
    .getByRole("button", { name: "プロジェクトの設定", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "プロジェクトの設定",
    exact: true,
  });
  await expect(
    dialog.getByRole("textbox", { name: "プロジェクト名", exact: true }),
  ).toBeDisabled();
  const setting = dialog.getByRole("checkbox", {
    name: "タスクの完了を通知する",
    exact: true,
  });
  await expect(setting).toBeEnabled();
  await setting.check();
  await expect(setting).toBeEnabled();
  expect(
    await client().notifications.completionProject({ projectId }),
  ).toMatchObject({ enabled: false });
  expect(
    await client("demo-member").notifications.completionProject({ projectId }),
  ).toMatchObject({ enabled: true });
});
test("a lost save response refreshes the project default before creating a task", async ({
  page,
}) => {
  await page.route("**/api/sync**", (route) => route.abort());
  await page.route(
    "**/api/rpc/notifications/saveCompletionProject",
    async (route) => {
      await route.fetch();
      await route.abort("failed");
    },
  );
  await login(page);
  await page
    .getByRole("button", { name: "プロジェクトの設定", exact: true })
    .click();
  const project = page.getByRole("dialog", {
    name: "プロジェクトの設定",
    exact: true,
  });
  const checkbox = project.getByRole("checkbox", {
    name: "タスクの完了を通知する",
    exact: true,
  });
  await expect(checkbox).toBeEnabled();
  await checkbox.check();
  await expect(checkbox).toBeEnabled();
  await expect(checkbox).toBeChecked();
  await expect(project.getByRole("alert")).toBeVisible();
  await project.getByRole("button", { name: "閉じる", exact: true }).click();
  await page
    .getByRole("button", { name: "タスクを追加", exact: true })
    .first()
    .click();
  await expect(
    page
      .getByRole("dialog", { name: "新しいタスク", exact: true })
      .getByRole("checkbox", { name: "タスクの完了を通知する", exact: true }),
  ).toBeChecked();
});
test("completion notification opens its task and completing one's own task creates no self notification", async ({
  page,
}) => {
  await projectPreference(true);
  const own = await create("自分で完了");
  await client().tasks.setStatus({
    id: own,
    status: "done",
    version: 1,
    operationId: crypto.randomUUID(),
  });
  expect(
    (await client().snapshot()).notifications.filter((n) => n.taskId === own),
  ).toHaveLength(0);
  const other = await create("他メンバーが完了");
  await client("demo-member").tasks.setStatus({
    id: other,
    status: "done",
    version: 1,
    operationId: crypto.randomUUID(),
  });
  await login(page);
  await page.getByRole("button", { name: /通知 \d+件/ }).click();
  const notification = page.getByRole("button", {
    name: /タスクの完了.*佐藤 美咲さんが「他メンバーが完了」を完了しました/,
  });
  await expect(notification).toBeVisible();
  await notification.click();
  await expect(
    page.getByRole("dialog", { name: "タスクの詳細", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "タスク名", exact: true }),
  ).toHaveValue("他メンバーが完了");
});
