import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { expect, type Page, test } from "@playwright/test";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import type { TaskFields } from "../packages/shared/src/index";

const screenshots = "output/task-delete-confirm/2026-10-11";
const fields: TaskFields = {
  title: "削除確認のテスト",
  description: "確認を取り消した場合は、このタスクを維持します。",
  status: "todo",
  priority: "none",
  assigneeId: null,
  dueDate: null,
  dueAt: null,
  attachmentIds: [],
};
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
async function fixture(page: Page, title = fields.title) {
  const api = client();
  const project = await api.projects.create({
    workspaceId: "workspace-main",
    name: `削除確認 ${crypto.randomUUID()}`,
    description: "一時環境だけの回帰テスト",
    color: "#9580cf",
    operationId: crypto.randomUUID(),
  });
  const task = await api.tasks.create({
    ...fields,
    title,
    projectId: project.id,
    operationId: crypto.randomUUID(),
  });
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: "demo-owner",
      url: test.info().project.use.baseURL ?? "http://127.0.0.1:8788",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.goto(`/?project=${project.id}`);
  await page.locator(".task-name").filter({ hasText: title }).click();
  await expect(detail(page)).toBeVisible();
  return task;
}
const detail = (page: Page) =>
  page.getByRole("dialog", { name: "タスクの詳細", exact: true });
const confirmation = (page: Page) =>
  page.getByRole("dialog", { name: "タスクを削除", exact: true });
async function ask(page: Page) {
  await detail(page).getByRole("button", { name: "削除", exact: true }).click();
  await expect(confirmation(page)).toBeVisible();
  return confirmation(page);
}

test("deletes after browser confirmations have been suppressed", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.confirm = () => false;
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const task = await fixture(page);
  const modal = await ask(page);
  await expect(modal.getByText(fields.title, { exact: true })).toBeVisible();
  await expect(modal).toContainText("チーム全員の共有データから削除されます");
  expect((await client().tasks.get({ id: task.id })).task.title).toBe(
    fields.title,
  );
  await page.screenshot({ path: `${screenshots}/desktop-confirm.png` });
  await modal
    .getByRole("button", { name: "タスクを削除する", exact: true })
    .click();
  await expect(confirmation(page)).toHaveCount(0);
  await expect(detail(page)).toHaveCount(0);
  await expect(
    page.locator(".task-name").filter({ hasText: fields.title }),
  ).toHaveCount(0);
  await expect(client().tasks.get({ id: task.id })).rejects.toMatchObject({
    status: 404,
  });
  expect(errors).toEqual([]);
});

test("cancel, Escape, close and backdrop keep the task and unsaved input", async ({
  page,
}) => {
  const task = await fixture(page);
  await detail(page).getByLabel("説明", { exact: true }).fill("未保存の入力");
  let writes = 0;
  await page.route("**/api/rpc/tasks/delete", (route) => {
    writes += 1;
    return route.continue();
  });
  for (const dismiss of ["cancel", "escape", "close", "backdrop"]) {
    const modal = await ask(page);
    if (dismiss === "cancel")
      await modal
        .getByRole("button", { name: "キャンセル", exact: true })
        .click();
    else if (dismiss === "escape") await page.keyboard.press("Escape");
    else if (dismiss === "close")
      await modal.getByRole("button", { name: "閉じる", exact: true }).click();
    else await page.mouse.click(4, 4);
    await expect(modal).toHaveCount(0);
    await expect(detail(page)).toBeVisible();
    await expect(detail(page).getByLabel("説明", { exact: true })).toHaveValue(
      "未保存の入力",
    );
    await expect(
      detail(page).getByRole("button", { name: "削除", exact: true }),
    ).toBeFocused();
  }
  expect(writes).toBe(0);
  expect((await client().tasks.get({ id: task.id })).task.description).toBe(
    fields.description,
  );
});

test("shows a failed deletion and retries the same operation safely", async ({
  page,
}) => {
  const task = await fixture(page);
  const requests: string[] = [];
  await page.route("**/api/rpc/tasks/delete", (route) => {
    requests.push(route.request().postData() ?? "");
    return requests.length === 1
      ? route.fulfill({
          status: 503,
          contentType: "application/json",
          body: '{"message":"Local test failure"}',
        })
      : route.continue();
  });
  await (await ask(page))
    .getByRole("button", { name: "タスクを削除する", exact: true })
    .click();
  await expect(confirmation(page)).toHaveCount(0);
  await expect(detail(page).getByRole("alert")).toBeVisible();
  expect((await client().tasks.get({ id: task.id })).task.title).toBe(
    fields.title,
  );
  await (await ask(page))
    .getByRole("button", { name: "タスクを削除する", exact: true })
    .click();
  await expect(detail(page)).toHaveCount(0);
  expect(requests).toHaveLength(2);
  expect(requests[1]).toBe(requests[0]);
  await expect(client().tasks.get({ id: task.id })).rejects.toMatchObject({
    status: 404,
  });
});

test("does not delete a task edited elsewhere until its latest version is loaded", async ({
  page,
}) => {
  const task = await fixture(page);
  await client().tasks.update({
    ...fields,
    id: task.id,
    version: 1,
    description: "別の端末で更新した内容",
    operationId: crypto.randomUUID(),
  });
  await (await ask(page))
    .getByRole("button", { name: "タスクを削除する", exact: true })
    .click();
  await expect(confirmation(page)).toHaveCount(0);
  await expect(detail(page).getByRole("alert")).toContainText("別の端末");
  expect((await client().tasks.get({ id: task.id })).task.version).toBe(2);
  await detail(page)
    .getByRole("button", { name: "最新の内容を読み込む", exact: false })
    .click();
  await expect(detail(page).getByLabel("説明", { exact: true })).toHaveValue(
    "別の端末で更新した内容",
  );
  await (await ask(page))
    .getByRole("button", { name: "タスクを削除する", exact: true })
    .click();
  await expect(detail(page)).toHaveCount(0);
  await expect(client().tasks.get({ id: task.id })).rejects.toMatchObject({
    status: 404,
  });
});

test("locks deletion while pending and makes only one request", async ({
  page,
}) => {
  await fixture(page);
  let writes = 0;
  let release: () => void = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/rpc/tasks/delete", async (route) => {
    writes += 1;
    await pending;
    await route.continue();
  });
  const modal = await ask(page);
  await modal
    .getByRole("button", { name: "タスクを削除する", exact: true })
    .click();
  await expect.poll(() => writes).toBe(1);
  await expect(
    modal.getByRole("button", { name: "削除中…", exact: true }),
  ).toBeDisabled();
  await expect(
    modal.getByRole("button", { name: "キャンセル", exact: true }),
  ).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.mouse.click(4, 4);
  await expect(modal).toBeVisible();
  expect(writes).toBe(1);
  release();
  await expect(detail(page)).toHaveCount(0);
  await expect(modal).toHaveCount(0);
});

test("blocks deletion if the connection goes offline during confirmation", async ({
  page,
  context,
}) => {
  const task = await fixture(page);
  const modal = await ask(page);
  await context.setOffline(true);
  try {
    await expect(
      modal.getByRole("button", { name: "タスクを削除する", exact: true }),
    ).toBeDisabled();
    await modal
      .getByRole("button", { name: "キャンセル", exact: true })
      .click();
    await expect(
      detail(page).getByRole("button", { name: "削除", exact: true }),
    ).toBeDisabled();
    expect((await client().tasks.get({ id: task.id })).task.title).toBe(
      fields.title,
    );
  } finally {
    await context.setOffline(false);
  }
});

test("keeps confirmation readable and cancellable with touch on narrow screens", async ({
  browser,
}) => {
  const context = await browser.newContext({
    hasTouch: true,
    viewport: { width: 360, height: 800 },
    colorScheme: "dark",
  });
  const page = await context.newPage();
  try {
    await page.addInitScript(() => {
      window.confirm = () => false;
    });
    const title = `非常に長いタスク名とURL https://example.test/${"a".repeat(110)}`;
    const task = await fixture(page, title);
    const modal = await ask(page);
    expect(
      await modal.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
    await page.screenshot({ path: `${screenshots}/mobile-confirm.png` });
    await page.touchscreen.tap(4, 4);
    await expect(modal).toHaveCount(0);
    await expect(detail(page)).toBeVisible();
    expect((await client().tasks.get({ id: task.id })).task.title).toBe(title);
    await (await ask(page))
      .getByRole("button", { name: "タスクを削除する", exact: true })
      .click();
    await expect(detail(page)).toHaveCount(0);
    await expect(client().tasks.get({ id: task.id })).rejects.toMatchObject({
      status: 404,
    });
  } finally {
    await context.close();
  }
});
