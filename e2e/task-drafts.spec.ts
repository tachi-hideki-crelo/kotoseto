import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { expect, type Page, test } from "@playwright/test";
import type { AppRouterClient } from "../packages/api/src/routers/index";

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
async function openNewTask(page: Page) {
  await page
    .getByRole("button", { name: "タスクを追加", exact: true })
    .first()
    .click();
  return page.getByRole("dialog", { name: "新しいタスク" });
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
  await page.goto("/?project=project-web");
});

test("a new task saved as a draft can be finished later and leaves no draft", async ({
  page,
}) => {
  const title = `下書きのタスク ${crypto.randomUUID().slice(0, 6)}`;
  let dialog = await openNewTask(page);
  await page.getByLabel("タスク名", { exact: true }).fill(title);
  await dialog.getByLabel("説明", { exact: true }).fill("続きはあとで");
  await dialog
    .getByRole("button", { name: "下書きに保存して閉じる", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  const saved = (await client().drafts.list()).drafts.find(
    (draft) => draft.fields.title === title,
  );
  expect(saved?.projectId).toBe("project-web");

  dialog = await openNewTask(page);
  await dialog.getByRole("button", { name: /^下書き(（\d+件）)?$/ }).click();
  await dialog.locator(".task-draft-open", { hasText: title }).click();
  await expect(page.getByLabel("タスク名", { exact: true })).toHaveValue(title);
  await expect(dialog.getByLabel("説明", { exact: true })).toHaveValue(
    "続きはあとで",
  );
  // Opened unchanged: closing asks nothing.
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "未保存の変更" })).toHaveCount(
    0,
  );
  await expect(dialog).toHaveCount(0);
  dialog = await openNewTask(page);
  await dialog.getByRole("button", { name: /^下書き(（\d+件）)?$/ }).click();
  await dialog.locator(".task-draft-open", { hasText: title }).click();
  await expect(page.getByLabel("タスク名", { exact: true })).toHaveValue(title);
  await dialog
    .getByRole("button", { name: "タスクを作成", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  expect(
    (await client().drafts.list()).drafts.some(
      (draft) => draft.id === saved?.id,
    ),
  ).toBe(false);
});

test("closing with input offers to keep it as a draft", async ({ page }) => {
  const title = `閉じるときの下書き ${crypto.randomUUID().slice(0, 6)}`;
  const dialog = await openNewTask(page);
  await page.getByLabel("タスク名", { exact: true }).fill(title);
  await page.keyboard.press("Escape");
  const confirm = page.getByRole("dialog", { name: "未保存の変更" });
  await expect(
    confirm.getByRole("button", { name: "編集を続ける", exact: true }),
  ).toBeVisible();
  await expect(
    confirm.getByRole("button", { name: "保存せずに閉じる", exact: true }),
  ).toBeVisible();
  await confirm
    .getByRole("button", { name: "下書きに保存", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  const saved = (await client().drafts.list()).drafts.find(
    (draft) => draft.fields.title === title,
  );
  expect(saved).toBeTruthy();
  if (saved)
    await client().drafts.delete({
      id: saved.id,
      version: saved.version,
      operationId: crypto.randomUUID(),
    });
});

test("a draft changed on another device keeps this device's input as a new draft", async ({
  page,
}) => {
  const title = `競合する下書き ${crypto.randomUUID().slice(0, 6)}`;
  const original = await client().drafts.save({
    projectId: "project-web",
    fields: {
      title,
      description: "",
      status: "todo",
      priority: "none",
      assigneeId: null,
      startDate: "",
      startTime: "",
      dueDate: "",
      dueTime: "",
      recurrence: null,
      completionNotificationsEnabled: null,
    },
    operationId: crypto.randomUUID(),
  });
  const dialog = await openNewTask(page);
  await dialog.getByRole("button", { name: /^下書き(（\d+件）)?$/ }).click();
  await dialog.locator(".task-draft-open", { hasText: title }).click();
  // Opening fetches the draft as it is now; wait until the form holds it.
  await expect(page.getByLabel("タスク名", { exact: true })).toHaveValue(title);
  // Another device updates the same draft meanwhile.
  await client().drafts.save({
    id: original.id,
    version: original.version,
    projectId: "project-web",
    fields: { ...original.fields, title: `${title} 別端末` },
    operationId: crypto.randomUUID(),
  });
  await dialog.getByLabel("説明", { exact: true }).fill("この端末の続き");
  await dialog
    .getByRole("button", { name: "下書きを更新して閉じる", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByText(
      "元の下書きがほかの端末で変更または削除されていたため、新しい下書きとして保存しました",
    ),
  ).toBeVisible();
  const drafts = (await client().drafts.list()).drafts.filter((draft) =>
    draft.fields.title.startsWith(title),
  );
  expect(drafts.map((draft) => draft.fields.description).sort()).toEqual([
    "",
    "この端末の続き",
  ]);
  for (const draft of drafts)
    await client().drafts.delete({
      id: draft.id,
      version: draft.version,
      operationId: crypto.randomUUID(),
    });
});

test("deleting a draft asks first", async ({ page }) => {
  const title = `削除する下書き ${crypto.randomUUID().slice(0, 6)}`;
  const draft = await client().drafts.save({
    projectId: "project-web",
    fields: {
      title,
      description: "",
      status: "todo",
      priority: "none",
      assigneeId: null,
      startDate: "",
      startTime: "",
      dueDate: "",
      dueTime: "",
      recurrence: null,
      completionNotificationsEnabled: null,
    },
    operationId: crypto.randomUUID(),
  });
  const dialog = await openNewTask(page);
  await dialog.getByRole("button", { name: /^下書き(（\d+件）)?$/ }).click();
  await dialog
    .getByRole("button", { name: `下書き「${title}」を削除`, exact: true })
    .click();
  await dialog.getByRole("button", { name: "やめる", exact: true }).click();
  expect(
    (await client().drafts.list()).drafts.some((d) => d.id === draft.id),
  ).toBe(true);
  await dialog
    .getByRole("button", { name: `下書き「${title}」を削除`, exact: true })
    .click();
  // Another device changes the draft while this one is asked about it.
  await client().drafts.save({
    id: draft.id,
    version: draft.version,
    projectId: "project-web",
    fields: { ...draft.fields, description: "ほかの端末で書き足し" },
    operationId: crypto.randomUUID(),
  });
  // A failed deletion keeps the question open, now about the version listed,
  // so deleting again is one press and succeeds.
  await page.route("**/api/rpc/drafts/delete", (route) => route.abort());
  await dialog.getByRole("button", { name: "削除する", exact: true }).click();
  await expect(dialog.getByRole("alert")).toBeVisible();
  await page.unroute("**/api/rpc/drafts/delete");
  await dialog.getByRole("button", { name: "削除する", exact: true }).click();
  await expect(
    dialog.locator(".task-draft-open", { hasText: title }),
  ).toHaveCount(0);
  await expect(
    dialog.getByRole("button", { name: "削除する", exact: true }),
  ).toHaveCount(0);
  expect(
    (await client().drafts.list()).drafts.some((d) => d.id === draft.id),
  ).toBe(false);
});

test("opening a draft over typed input can keep that input as a draft first", async ({
  page,
}) => {
  const title = `開く下書き ${crypto.randomUUID().slice(0, 6)}`;
  const typed = `入力中のタスク ${crypto.randomUUID().slice(0, 6)}`;
  await client().drafts.save({
    projectId: "project-web",
    fields: {
      title,
      description: "",
      status: "todo",
      priority: "none",
      assigneeId: null,
      startDate: "",
      startTime: "",
      dueDate: "",
      dueTime: "",
      recurrence: null,
      completionNotificationsEnabled: null,
    },
    operationId: crypto.randomUUID(),
  });
  const dialog = await openNewTask(page);
  await page.getByLabel("タスク名", { exact: true }).fill(typed);
  await dialog.getByRole("button", { name: /^下書き(（\d+件）)?$/ }).click();
  await dialog.locator(".task-draft-open", { hasText: title }).click();
  await dialog
    .getByRole("button", { name: "下書きに保存して開く", exact: true })
    .click();
  await expect(page.getByLabel("タスク名", { exact: true })).toHaveValue(title);
  const drafts = (await client().drafts.list()).drafts.filter(
    (draft) => draft.fields.title === typed || draft.fields.title === title,
  );
  expect(drafts.map((draft) => draft.fields.title).sort()).toEqual(
    [title, typed].sort(),
  );
  for (const draft of drafts)
    await client().drafts.delete({
      id: draft.id,
      version: draft.version,
      operationId: crypto.randomUUID(),
    });
});
