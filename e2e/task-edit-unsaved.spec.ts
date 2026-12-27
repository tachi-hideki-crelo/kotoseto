import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { expect, type Page, test } from "@playwright/test";
import type { AppRouterClient } from "../packages/api/src/routers/index";

// Subscriptions are limited to 60 a minute per person, and the suite already
// runs close to that as demo-owner.
const userId = "demo-member";

function client(): AppRouterClient {
  return createORPCClient(
    new RPCLink({
      url: `${test.info().project.use.baseURL}/api/rpc`,
      fetch: (request, init) => {
        const input = new Request(request, init);
        input.headers.set("Cookie", `taskroom_dev=${userId}`);
        return fetch(input);
      },
    }),
  );
}

const created: string[] = [];
test.afterEach(async () => {
  for (const id of created.splice(0)) {
    const { task } = await client().tasks.get({ id });
    await client().tasks.delete({
      id,
      version: task.version,
      operationId: crypto.randomUUID(),
    });
  }
});

async function openTask(page: Page) {
  const title = `編集の確認 ${crypto.randomUUID().slice(0, 6)}`;
  const { id } = await client().tasks.create({
    title,
    projectId: "project-web",
    operationId: crypto.randomUUID(),
  });
  created.push(id);
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: userId,
      url: test.info().project.use.baseURL ?? "http://127.0.0.1:8830",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.goto("/?project=project-web");
  const row = page
    .getByRole("button", { name: `${title} Webサイト制作`, exact: true })
    .first();
  await row.click();
  const form = page.getByRole("dialog", { name: "タスクの詳細", exact: true });
  await expect(form.getByLabel("タスク名", { exact: true })).toBeEnabled();
  return { id, title, row, form };
}
const question = (page: Page) =>
  page.getByRole("dialog", { name: "未保存の変更", exact: true });

test("closing an edited task asks first; an untouched one closes at once", async ({
  page,
}) => {
  const { id, title, row, form } = await openTask(page);
  await page.keyboard.press("Escape");
  await expect(form).toBeHidden();
  await expect(question(page)).toHaveCount(0);

  await row.click();
  const name = form.getByLabel("タスク名", { exact: true });
  await expect(name).toBeEnabled();
  await name.fill(`${title} 変更`);
  await page.keyboard.press("Escape");
  await expect(question(page)).toContainText("変更を保存せずに閉じますか？");
  // A draft holds a new task only.
  await expect(
    question(page).getByRole("button", { name: "下書きに保存", exact: true }),
  ).toHaveCount(0);
  await question(page)
    .getByRole("button", { name: "編集を続ける", exact: true })
    .click();
  await expect(name).toHaveValue(`${title} 変更`);

  // Typed back to what it was: nothing to lose.
  await name.fill(title);
  await form.getByRole("button", { name: "閉じる", exact: true }).click();
  await expect(form).toBeHidden();
  await expect(question(page)).toHaveCount(0);

  await row.click();
  await expect(name).toBeEnabled();
  await name.fill(`${title} 変更`);
  await form.getByRole("button", { name: "閉じる", exact: true }).click();
  await question(page)
    .getByRole("button", { name: "保存せずに閉じる", exact: true })
    .click();
  await expect(form).toBeHidden();
  expect((await client().tasks.get({ id })).task.title).toBe(title);
});

test("completing from the dialog is already saved, but other edits still ask", async ({
  page,
}) => {
  const { id, title, form } = await openTask(page);
  const name = form.getByLabel("タスク名", { exact: true });
  await name.fill(`${title} 変更`);
  await form
    .getByRole("button", { name: "このタスクを完了する", exact: true })
    .click();
  await expect(
    form.getByRole("button", { name: "完了済み · 未着手に戻す", exact: true }),
  ).toBeEnabled();
  await page.keyboard.press("Escape");
  await question(page)
    .getByRole("button", { name: "編集を続ける", exact: true })
    .click();
  // Only the status differs from when the dialog opened, and it is saved.
  await name.fill(title);
  await page.keyboard.press("Escape");
  await expect(form).toBeHidden();
  await expect(question(page)).toHaveCount(0);
  expect((await client().tasks.get({ id })).task.status).toBe("done");
});

test("a deadline that is set and removed again leaves nothing unsaved", async ({
  page,
}) => {
  const { form } = await openTask(page);
  const mode = form.getByLabel("期限", { exact: true });
  await mode.selectOption("date");
  await form.getByLabel("期限の日付", { exact: true }).click();
  const calendar = page.getByRole("dialog", {
    name: "期限の日付を選択",
    exact: true,
  });
  await calendar.getByRole("button", { name: /月15日$/ }).click();
  await expect(form.getByLabel("期限の日付", { exact: true })).toHaveValue(
    /-15$/,
  );
  await page.keyboard.press("Escape");
  await question(page)
    .getByRole("button", { name: "編集を続ける", exact: true })
    .click();
  await mode.selectOption("none");
  await page.keyboard.press("Escape");
  await expect(form).toBeHidden();
  await expect(question(page)).toHaveCount(0);
});

test("loading the latest content after a conflict leaves nothing unsaved", async ({
  page,
}) => {
  const { id, title, form } = await openTask(page);
  await form.getByLabel("タスク名", { exact: true }).fill(`${title} 自分`);
  const { task } = await client().tasks.get({ id });
  await client().tasks.setStatus({
    id,
    version: task.version,
    status: "in_progress",
    operationId: crypto.randomUUID(),
  });
  await form.getByRole("button", { name: "変更を保存", exact: true }).click();
  const reload = form.getByRole("button", {
    name: "最新の内容を読み込む",
    exact: false,
  });
  await expect(reload).toBeEnabled();
  // The refused save keeps the input, so closing still asks.
  await page.keyboard.press("Escape");
  await question(page)
    .getByRole("button", { name: "編集を続ける", exact: true })
    .click();
  // The button is off while a background read runs, which swallows a click.
  await expect(async () => {
    await reload.click({ timeout: 1000 });
    await expect(form.getByLabel("タスク名", { exact: true })).toHaveValue(
      title,
      { timeout: 500 },
    );
  }).toPass({ timeout: 15000 });
  // The change made elsewhere is what was read, not the copy at hand.
  await expect(form.getByLabel("ステータス", { exact: true })).toHaveValue(
    "in_progress",
  );
  await page.keyboard.press("Escape");
  await expect(form).toBeHidden();
  await expect(question(page)).toHaveCount(0);
});

test("the latest content cannot be loaded over an upload still running", async ({
  page,
}) => {
  const { id, title, form } = await openTask(page);
  await form.getByLabel("タスク名", { exact: true }).fill(`${title} 自分`);
  const { task } = await client().tasks.get({ id });
  await client().tasks.setStatus({
    id,
    version: task.version,
    status: "in_progress",
    operationId: crypto.randomUUID(),
  });
  await form.getByRole("button", { name: "変更を保存", exact: true }).click();
  const reload = form.getByRole("button", {
    name: "最新の内容を読み込む",
    exact: false,
  });
  await expect(reload).toBeEnabled();
  // Nothing but the upload is left to lose.
  await form.getByLabel("タスク名", { exact: true }).fill(title);
  let finish = () => {};
  const held = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await page.route("**/api/files/**", async (route) => {
    await held;
    await route.continue();
  });
  await form.locator('input[type="file"]').setInputFiles({
    name: "memo.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.4\n%%EOF"),
  });
  await expect(reload).toBeDisabled();
  // A file on its way is input too.
  await page.keyboard.press("Escape");
  await question(page)
    .getByRole("button", { name: "編集を続ける", exact: true })
    .click();
  finish();
  await expect(reload).toBeEnabled();
  // Uploaded but not saved with the task yet: still something to lose.
  await expect(form.getByText("memo.pdf").first()).toBeVisible();
  await page.keyboard.press("Escape");
  await question(page)
    .getByRole("button", { name: "保存せずに閉じる", exact: true })
    .click();
  await expect(form).toBeHidden();
});

test("nothing can be typed while a save runs, so nothing typed is lost", async ({
  page,
}) => {
  const { id, title, form } = await openTask(page);
  const name = form.getByLabel("タスク名", { exact: true });
  await name.fill(`${title} 保存`);
  let finish = () => {};
  const held = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await page.route("**/api/rpc/tasks/update", async (route) => {
    await held;
    await route.continue();
  });
  await form.getByRole("button", { name: "変更を保存", exact: true }).click();
  for (const label of ["タスク名", "説明", "ステータス", "優先度", "担当者"])
    await expect(form.getByLabel(label, { exact: true })).toBeDisabled();
  finish();
  await expect(form).toBeHidden();
  expect((await client().tasks.get({ id })).task.title).toBe(`${title} 保存`);
});
