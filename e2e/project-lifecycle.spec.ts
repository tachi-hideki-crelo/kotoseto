import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { expect, type Page, test } from "@playwright/test";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import {
  DEFAULT_LAYOUT,
  type Layout,
  tokyoDate,
} from "../packages/shared/src/index";

const shots = "output/project-lifecycle/2026-10-12";
const fields = {
  title: "作成済みのタスク",
  description: "設定の削除後も残ります。",
  status: "todo" as const,
  priority: "none" as const,
  assigneeId: "demo-member",
  dueDate: tokyoDate(),
  dueAt: null,
  attachmentIds: [],
};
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
let original: Layout;
const fixtures: { id: string; user: string }[] = [];
async function layout(value: Layout) {
  const snapshot = await client().snapshot();
  await client().layout.save({
    workspaceId: "workspace-main",
    layout: value,
    version: snapshot.layoutVersion,
    operationId: crypto.randomUUID(),
  });
}
async function project(user = "demo-owner", invite = true) {
  const result = await client(user).projects.create({
    workspaceId: "workspace-main",
    name: `操作の確認 ${crypto.randomUUID().slice(0, 6)}`,
    description: "削除・退出・追放の動作確認",
    color: "#6686b0",
    operationId: crypto.randomUUID(),
  });
  fixtures.push({ id: result.id, user });
  if (invite) {
    const other = user === "demo-owner" ? "demo-member" : "demo-owner";
    const invitation = await client(user).invitations.create({
      projectId: result.id,
      email:
        other === "demo-member" ? "member@example.test" : "owner@example.test",
      operationId: crypto.randomUUID(),
    });
    await client(other).invitations.accept({
      token: new URL(invitation.url).hash.slice("#invite=".length),
      operationId: crypto.randomUUID(),
    });
  }
  return result.id;
}
async function login(page: Page, id: string, user = "demo-owner") {
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: user,
      url: test.info().project.use.baseURL,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.goto(`/?project=${id}`);
  await expect(
    page.getByRole("button", { name: "プロジェクトの設定", exact: true }),
  ).toBeVisible();
}
const settings = (page: Page) =>
  page.getByRole("dialog", { name: "プロジェクトの設定", exact: true });
const confirm = (page: Page, name: string) =>
  page.getByRole("dialog", { name, exact: true });
async function openSettings(page: Page) {
  await page
    .getByRole("button", { name: "プロジェクトの設定", exact: true })
    .click();
  await expect(settings(page)).toBeVisible();
}
test.beforeEach(async () => {
  original = (await client().snapshot()).layout;
  await layout({ ...DEFAULT_LAYOUT, theme: "light" });
});
test.afterEach(async () => {
  for (const fixture of fixtures.splice(0)) {
    if (
      (await client(fixture.user).snapshot()).projects.some(
        (p) => p.id === fixture.id,
      )
    )
      await client(fixture.user).projects.delete({
        id: fixture.id,
        operationId: crypto.randomUUID(),
      });
  }
  await layout(original);
});

test("deleting a recurrence only removes its setting, with cancel and safe failure retry", async ({
  page,
}) => {
  const id = await project();
  const task = await client().tasks.create({
    ...fields,
    projectId: id,
    recurrence: { unit: "month", interval: 1, advanceDays: 1 },
    operationId: crypto.randomUUID(),
  });
  await login(page, id);
  await page
    .getByRole("button", { name: "設定とアカウント", exact: true })
    .click();
  await page
    .getByRole("button", { name: "定期タスクの管理", exact: true })
    .click();
  const manager = confirm(page, "定期タスクの管理");
  await manager.getByLabel("プロジェクト", { exact: true }).selectOption(id);
  const row = manager.locator(".recurring-item");
  await row.getByRole("button", { name: "設定を削除", exact: true }).click();
  const dialog = confirm(page, "定期タスクの設定を削除");
  await expect(dialog).toContainText("作成済みのタスクは残ります");
  await dialog.getByRole("button", { name: "キャンセル", exact: true }).click();
  expect(
    (await client().recurringTasks.list({ projectId: id })).tasks,
  ).toHaveLength(1);
  const requests: string[] = [];
  await page.route("**/api/rpc/recurringTasks/delete", (route) => {
    requests.push(route.request().postData() ?? "");
    return requests.length === 1
      ? route.fulfill({ status: 503, body: "{}" })
      : route.continue();
  });
  await row.getByRole("button", { name: "設定を削除", exact: true }).click();
  await dialog
    .getByRole("button", { name: "設定を削除する", exact: true })
    .click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  expect((await client().tasks.get({ id: task.id })).task.title).toBe(
    fields.title,
  );
  await dialog
    .getByRole("button", { name: "設定を削除する", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  await expect(row).toHaveCount(0);
  expect(requests).toHaveLength(2);
  expect(requests[1]).toBe(requests[0]);
  expect((await client().recurringTasks.list({ projectId: id })).tasks).toEqual(
    [],
  );
  expect(
    (await client().tasks.get({ id: task.id })).task.recurringTaskId,
  ).toBeNull();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(
    page.locator(".task-row").filter({ hasText: fields.title }),
  ).toHaveCount(1);
  await page.screenshot({
    path: `${shots}/recurring-removed-task-preserved.png`,
  });
});

test("host deletion is explicit, leaves other projects intact and returns to home", async ({
  page,
}) => {
  const id = await project();
  const before = (await client().snapshot()).projects
    .filter((p) => p.id !== id)
    .map((p) => p.id)
    .sort();
  await client().tasks.create({
    ...fields,
    projectId: id,
    operationId: crypto.randomUUID(),
  });
  await login(page, id);
  await page.addInitScript(() => {
    window.confirm = () => false;
  });
  await openSettings(page);
  await settings(page)
    .getByRole("button", { name: "プロジェクトを削除", exact: true })
    .click();
  const dialog = confirm(page, "プロジェクトを削除");
  await expect(dialog).toContainText("チーム全員の共有データから削除されます");
  await expect(dialog).toContainText("個人メモは残ります");
  await page.screenshot({ path: `${shots}/desktop-project-confirm.png` });
  await page.mouse.click(4, 4);
  await expect(dialog).toHaveCount(0);
  await expect(settings(page)).toBeVisible();
  expect((await client().snapshot()).projects.some((p) => p.id === id)).toBe(
    true,
  );
  await settings(page)
    .getByRole("button", { name: "プロジェクトを削除", exact: true })
    .click();
  await dialog
    .getByRole("button", { name: "プロジェクトを削除する", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).not.toHaveURL(new RegExp(id));
  expect((await client().snapshot()).projects.map((p) => p.id).sort()).toEqual(
    before,
  );
  expect(
    (await client("demo-member").snapshot()).projects.some((p) => p.id === id),
  ).toBe(false);
});

test("project failure stays reviewable and retries without a duplicate request while busy", async ({
  page,
}) => {
  const id = await project();
  await login(page, id);
  await openSettings(page);
  const requests: string[] = [];
  let release: () => void = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/rpc/projects/delete", async (route) => {
    requests.push(route.request().postData() ?? "");
    if (requests.length === 1) {
      await pending;
      return route.fulfill({ status: 503, body: "{}" });
    }
    return route.continue();
  });
  await settings(page)
    .getByRole("button", { name: "プロジェクトを削除", exact: true })
    .click();
  const dialog = confirm(page, "プロジェクトを削除");
  await dialog
    .getByRole("button", { name: "プロジェクトを削除する", exact: true })
    .click();
  await expect(
    dialog.getByRole("button", { name: "処理中…", exact: true }),
  ).toBeDisabled();
  await expect(
    dialog.getByRole("button", { name: "キャンセル", exact: true }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.mouse.click(4, 4);
  await expect(dialog).toBeVisible();
  expect(requests).toHaveLength(1);
  release();
  await expect(dialog.getByRole("alert")).toBeVisible();
  expect((await client().snapshot()).projects.some((p) => p.id === id)).toBe(
    true,
  );
  await dialog
    .getByRole("button", { name: "プロジェクトを削除する", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(requests).toHaveLength(2);
  expect(requests[1]).toBe(requests[0]);
});

test("an invited member can only leave and a workspace member can host their own project", async ({
  page,
}) => {
  const id = await project();
  await login(page, id, "demo-member");
  await openSettings(page);
  await expect(
    settings(page).getByLabel("プロジェクト名", { exact: true }),
  ).toBeDisabled();
  await expect(
    settings(page).getByRole("button", { name: "設定を保存", exact: true }),
  ).toHaveCount(0);
  await expect(
    settings(page).getByRole("button", {
      name: "プロジェクトを削除",
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(
    settings(page).getByRole("button", { name: /追放/ }),
  ).toHaveCount(0);
  await settings(page)
    .getByRole("button", { name: "プロジェクトから退出", exact: true })
    .click();
  const dialog = confirm(page, "プロジェクトから退出");
  await dialog.getByRole("button", { name: "退出する", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page).not.toHaveURL(new RegExp(id));
  await page.reload();
  expect(
    (await client("demo-member").snapshot()).projects.some((p) => p.id === id),
  ).toBe(false);
  expect((await client().snapshot()).projects.some((p) => p.id === id)).toBe(
    true,
  );
  const ownId = await project("demo-member", false);
  await login(page, ownId, "demo-member");
  await openSettings(page);
  await expect(
    settings(page).getByRole("button", {
      name: "プロジェクトを削除",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    settings(page).getByRole("button", {
      name: "プロジェクトから退出",
      exact: true,
    }),
  ).toHaveCount(0);
});

test("host expulsion revokes an open member screen and preserves the shared task", async ({
  page,
  browser,
}) => {
  const id = await project();
  const task = await client().tasks.create({
    ...fields,
    projectId: id,
    operationId: crypto.randomUUID(),
  });
  const peerContext = await browser.newContext();
  try {
    const peer = await peerContext.newPage();
    await login(peer, id, "demo-member");
    await openSettings(peer);
    await login(page, id);
    await openSettings(page);
    const name = (await client().snapshot()).people.find(
      (p) => p.id === "demo-member",
    )?.name;
    await settings(page)
      .getByRole("button", {
        name: `${name}をプロジェクトから追放`,
        exact: true,
      })
      .click();
    const dialog = confirm(page, "メンバーを追放");
    await dialog
      .getByRole("button", { name: "キャンセル", exact: true })
      .click();
    expect(
      (await client("demo-member").snapshot()).projects.some(
        (p) => p.id === id,
      ),
    ).toBe(true);
    await settings(page)
      .getByRole("button", {
        name: `${name}をプロジェクトから追放`,
        exact: true,
      })
      .click();
    await dialog.getByRole("button", { name: "追放する", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(
      settings(page).getByRole("button", { name: /追放/ }),
    ).toHaveCount(0);
    await expect(settings(peer)).toHaveCount(0);
    await expect(peer).not.toHaveURL(new RegExp(id));
    expect(
      (await client().tasks.get({ id: task.id })).task.assigneeId,
    ).toBeNull();
    await expect(
      client("demo-member").tasks.get({ id: task.id }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  } finally {
    await peerContext.close();
  }
});

test("narrow touch confirmation stays readable and disables deletion offline", async ({
  page,
  context,
}) => {
  const id = await project();
  await page.setViewportSize({ width: 320, height: 740 });
  await login(page, id);
  await openSettings(page);
  await settings(page)
    .getByRole("button", { name: "プロジェクトを削除", exact: true })
    .click();
  const dialog = confirm(page, "プロジェクトを削除");
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  await page.screenshot({ path: `${shots}/narrow-project-confirm.png` });
  await context.setOffline(true);
  try {
    await expect(
      dialog.getByRole("button", {
        name: "プロジェクトを削除する",
        exact: true,
      }),
    ).toBeDisabled();
    await dialog
      .getByRole("button", { name: "キャンセル", exact: true })
      .click();
    await expect(dialog).toHaveCount(0);
    expect((await client().snapshot()).projects.some((p) => p.id === id)).toBe(
      true,
    );
  } finally {
    await context.setOffline(false);
  }
});
