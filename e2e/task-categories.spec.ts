import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import type { PROJECT_COLORS } from "../packages/shared/src/index";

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
const tag = () => crypto.randomUUID().slice(0, 6);
const createCategory = (
  projectId: string,
  name: string,
  emoji: string,
  color: "#62866b" | "#c27b61" | "#6686b0" = "#6686b0",
) =>
  client().categories.create({
    projectId,
    name,
    emoji,
    color,
    operationId: crypto.randomUUID(),
  });
const createTask = (title: string, categoryIds?: string[]) =>
  client().tasks.create({
    title,
    projectId: "project-web",
    categoryIds,
    operationId: crypto.randomUUID(),
  });
async function open(page: Page, user = "demo-owner") {
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: user,
      url: test.info().project.use.baseURL ?? "http://127.0.0.1:8788",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.goto("/?project=project-web");
}
async function openProjectSettings(page: Page) {
  await page
    .getByRole("button", { name: "プロジェクトの設定", exact: true })
    .first()
    .click();
  return page.getByRole("dialog", { name: "プロジェクトの設定", exact: true });
}
const row = (page: Page, title: string) =>
  page.locator(".task-row").filter({ hasText: title });
const openTask = (page: Page, title: string) =>
  row(page, title).locator(".task-open-target").click();

// Every test starts from projects without categories, and so do other files.
async function clearCategories() {
  const { categories = [] } = await client().snapshot({});
  for (const { id } of categories)
    await client().categories.delete({ id, operationId: crypto.randomUUID() });
}
test.beforeEach(clearCategories);
test.afterEach(clearCategories);

test("a category is made while adding a task, and never grows its row", async ({
  page,
}) => {
  const title = `札の確認 ${tag()}`;
  const plain = `札なしの確認 ${tag()}`;
  await createTask(plain);
  await open(page);
  await page
    .getByRole("button", { name: "タスクを追加", exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: "新しいタスク" });
  await dialog.getByLabel("タスク名").fill(title);
  await dialog.getByRole("button", { name: "新しく作る" }).click();
  const form = dialog.getByRole("group", { name: "新しいカテゴリ" });
  const name = form.getByLabel("カテゴリの名前");
  await expect(name).toBeFocused();
  await name.fill("デザイン");
  // A category still being made is not lost without a word.
  await dialog.getByRole("button", { name: "タスクを作成" }).click();
  const unfinished = dialog.getByText(/^作りかけのカテゴリがあります/);
  await expect(unfinished).toBeVisible();
  await name.fill("デザイナー");
  await dialog.getByRole("button", { name: "下書きに保存して閉じる" }).click();
  await expect(unfinished).toBeVisible();
  await expect(name).toHaveValue("デザイナー");
  await name.fill("デザイン");
  await form.getByRole("button", { name: /^カテゴリの絵文字を選択/ }).click();
  await form.getByRole("button", { name: "絵文字 🎨", exact: true }).click();
  await name.press("Enter");
  const chosen = dialog.getByRole("button", { name: "デザイン", exact: true });
  await expect(chosen).toHaveAttribute("aria-pressed", "true");
  await expect(
    dialog.getByRole("button", { name: "新しく作る" }),
  ).toBeFocused();
  await dialog.getByRole("button", { name: "タスクを作成" }).click();
  await expect(dialog).toHaveCount(0);

  // One category: its emoji and name.
  const label = row(page, title).locator(".category-badge");
  await expect(label).toHaveText("🎨デザイン");
  const height = async (text: string) =>
    (await row(page, text).first().boundingBox())?.height;
  for (const width of [1440, 360]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await height(title), `${width}px`).toBe(await height(plain));
  }

  // More than one: the emojis only, with their names for a screen reader.
  await page.setViewportSize({ width: 1440, height: 900 });
  await createCategory("project-web", "買い物", "🛒");
  await page.reload();
  await openTask(page, title);
  const details = page.getByRole("dialog", { name: "タスクの詳細" });
  await details.getByRole("button", { name: "買い物", exact: true }).click();
  await details.getByRole("button", { name: "変更を保存" }).click();
  await expect(details).toHaveCount(0);
  const emojis = row(page, title).locator(".category-emojis");
  await expect(emojis).toHaveAttribute("title", "デザイン、買い物");
  await expect(emojis.locator(".category-emoji")).toHaveText(["🎨", "🛒"]);
  await expect(
    row(page, title).getByRole("button", { name: /デザイン、買い物$/ }),
  ).toBeVisible();
  for (const width of [1440, 360]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await height(title), `${width}px`).toBe(await height(plain));
  }
});

test("long names stay on one line with every emoji in view", async ({
  page,
}) => {
  const title = `長い名前の確認 ${tag()}`;
  const plain = `長い名前の比較 ${tag()}`;
  const project = await client().projects.create({
    workspaceId: (await client().snapshot({})).workspace?.id ?? "",
    name: "とても長いプロジェクトの名前".repeat(4),
    description: "",
    color: "#62866b",
    emoji: "📁",
    operationId: crypto.randomUUID(),
  });
  const { id } = await createCategory(project.id, "あ".repeat(20), "🎨");
  for (const [name, categoryIds] of [
    [title, [id]],
    [plain, []],
  ] as const)
    await client().tasks.create({
      title: name,
      description: "説明の印も並びます",
      projectId: project.id,
      categoryIds: [...categoryIds],
      operationId: crypto.randomUUID(),
    });
  await page.setViewportSize({ width: 360, height: 800 });
  await open(page);
  await page.goto(`/?project=${project.id}`);
  const item = row(page, title);
  const bounds = await item.boundingBox();
  expect(bounds?.height).toBe((await row(page, plain).boundingBox())?.height);
  for (const emoji of ["📁", "🎨"]) {
    const box = await item.getByText(emoji, { exact: true }).boundingBox();
    expect(box && bounds).toBeTruthy();
    if (!box || !bounds) return;
    expect(box.width).toBeGreaterThan(10);
    expect(box.x + box.width).toBeLessThanOrEqual(bounds.x + bounds.width);
  }
  // Nor does a long name widen a dialog.
  const fits = (dialog: Locator) =>
    dialog.evaluate((element) => element.scrollWidth <= element.clientWidth);
  const settings = await openProjectSettings(page);
  await expect(settings.locator(".category-row")).toHaveCount(1);
  expect(await fits(settings)).toBe(true);
  await settings.getByRole("button", { name: /を編集$/ }).click();
  expect(await fits(settings)).toBe(true);
  await settings.getByRole("button", { name: "閉じる", exact: true }).click();
  await openTask(page, title);
  const details = page.getByRole("dialog", { name: "タスクの詳細" });
  await expect(details.locator(".category-options > button")).toHaveCount(2);
  expect(await fits(details)).toBe(true);
  await details.getByRole("button", { name: "閉じる", exact: true }).click();
  // The list behind a card of the overview.
  await page
    .getByRole("button", { name: "すべてのタスクの詳細を見る", exact: true })
    .click();
  const found = (name: string) =>
    page.locator(".summary-detail-task").filter({ hasText: name });
  await expect(found(title).locator(".category-badge")).toBeVisible();
  await expect(
    found(title).getByRole("button", {
      name: `${title}の詳細を開く（カテゴリ：${"あ".repeat(20)}）`,
      exact: true,
    }),
  ).toBeVisible();
  for (const width of [360, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    expect((await found(title).boundingBox())?.height).toBe(
      (await found(plain).boundingBox())?.height,
    );
  }
  await client().projects.delete({
    id: project.id,
    operationId: crypto.randomUUID(),
  });
});

test("three categories are the most, and a move says which one comes off", async ({
  page,
}) => {
  const title = `移動の確認 ${tag()}`;
  const ids: string[] = [];
  for (const [name, emoji] of [
    ["デザイン", "🎨"],
    ["買い物", "🛒"],
    ["連絡", "📞"],
    ["会議", "📅"],
  ])
    ids.push((await createCategory("project-web", name, emoji)).id);
  const there = await createCategory("project-brand", "デザイン", "🎬");
  const task = await createTask(title, ids.slice(0, 2));
  await open(page);
  await openTask(page, title);
  const dialog = page.getByRole("dialog", { name: "タスクの詳細" });
  await dialog.getByRole("button", { name: "連絡", exact: true }).click();
  await expect(
    dialog.getByRole("button", { name: "会議", exact: true }),
  ).toBeDisabled();
  await expect(
    dialog.getByText(/^カテゴリは3つまで付けられます/),
  ).toBeVisible();

  const project = dialog.getByLabel("プロジェクト", { exact: true });
  await project.selectOption("project-brand");
  const missing = dialog.locator(".category-missing");
  await expect(missing).toHaveText(
    "「買い物」「連絡」は、選んだプロジェクトに無いため外れます。",
  );
  await expect(
    dialog.getByRole("button", { name: "デザイン", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  // Nothing was lost by looking at the other project.
  await project.selectOption("project-web");
  await expect(missing).toHaveCount(0);
  for (const name of ["デザイン", "買い物", "連絡"])
    await expect(
      dialog.getByRole("button", { name, exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
  await project.selectOption("project-brand");
  await dialog.getByRole("button", { name: "変更を保存" }).click();
  await expect(dialog).toHaveCount(0);
  const saved = await client().tasks.get({ id: task.id });
  expect(saved.task.categoryIds).toEqual([there.id]);
});

test("a category made in the form counts at once, also by name in another project", async ({
  page,
}) => {
  const title = `作ってすぐの確認 ${tag()}`;
  const there = await createCategory("project-brand", "デザイン", "🎬");
  await open(page);
  await expect(page.locator(".view-list")).toBeVisible();
  // The new category does not come back from the server meanwhile.
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/rpc/snapshot", async (route) => {
    await held;
    await route.continue();
  });
  await page
    .getByRole("button", { name: "タスクを追加", exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: "新しいタスク" });
  await dialog.getByLabel("タスク名").fill(title);
  await dialog.getByRole("button", { name: "新しく作る" }).click();
  await dialog.getByLabel("カテゴリの名前").fill("デザイン");
  await dialog.getByRole("button", { name: "作って付ける" }).click();
  const chosen = dialog.getByRole("button", { name: "デザイン", exact: true });
  await expect(chosen).toHaveAttribute("aria-pressed", "true");
  await dialog
    .getByLabel("プロジェクト", { exact: true })
    .selectOption("project-brand");
  await expect(chosen).toHaveAttribute("aria-pressed", "true");
  const [request] = await Promise.all([
    page.waitForRequest("**/api/rpc/tasks/create"),
    dialog.getByRole("button", { name: "タスクを作成" }).click(),
  ]);
  expect(JSON.stringify(request.postDataJSON())).toContain(there.id);
  release();
  await expect(dialog).toHaveCount(0);
});

test("a draft keeps its categories", async ({ page }) => {
  const title = `下書きの確認 ${tag()}`;
  await createCategory("project-web", "デザイン", "🎨");
  await open(page);
  const add = page
    .getByRole("button", { name: "タスクを追加", exact: true })
    .first();
  await add.click();
  const dialog = page.getByRole("dialog", { name: "新しいタスク" });
  await dialog.getByLabel("タスク名").fill(title);
  const chosen = dialog.getByRole("button", { name: "デザイン", exact: true });
  await chosen.click();
  await dialog.getByRole("button", { name: "下書きに保存して閉じる" }).click();
  await expect(dialog).toHaveCount(0);

  await add.click();
  await dialog.getByRole("button", { name: /^下書き(（\d+件）)?$/ }).click();
  await dialog.locator(".task-draft-open", { hasText: title }).click();
  await expect(chosen).toHaveAttribute("aria-pressed", "true");
  // Opened unchanged: closing asks nothing.
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await add.click();
  await dialog.getByRole("button", { name: /^下書き(（\d+件）)?$/ }).click();
  await dialog.locator(".task-draft-open", { hasText: title }).click();
  await expect(chosen).toHaveAttribute("aria-pressed", "true");
  await dialog.getByRole("button", { name: "タスクを作成" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row(page, title).locator(".category-badge")).toHaveText(
    "🎨デザイン",
  );
});

test("a category made under the name of a missing one is put on the task", async ({
  page,
}) => {
  const title = `同じ名前の確認 ${tag()}`;
  const { id } = await createCategory("project-web", "デザイン", "🎨");
  const task = await createTask(title, [id]);
  await open(page);
  await openTask(page, title);
  const dialog = page.getByRole("dialog", { name: "タスクの詳細" });
  await dialog
    .getByLabel("プロジェクト", { exact: true })
    .selectOption("project-brand");
  await expect(dialog.locator(".category-missing")).toBeVisible();
  await dialog.getByRole("button", { name: "新しく作る" }).click();
  await dialog.getByLabel("カテゴリの名前").fill("デザイン");
  await dialog.getByRole("button", { name: "作って付ける" }).click();
  await expect(
    dialog.getByRole("button", { name: "デザイン", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.locator(".category-missing")).toHaveCount(0);
  await dialog.getByRole("button", { name: "変更を保存" }).click();
  await expect(dialog).toHaveCount(0);
  const { categories = [] } = await client().snapshot({});
  const there = categories.find(
    ({ projectId }) => projectId === "project-brand",
  );
  const saved = await client().tasks.get({ id: task.id });
  expect(saved.task.categoryIds).toEqual([there?.id]);
});

test("a fourth category by name leaves the three chosen here alone", async ({
  page,
}) => {
  const title = `四つ目の確認 ${tag()}`;
  const ids: string[] = [];
  for (const name of ["デザイン", "買い物"])
    ids.push((await createCategory("project-web", name, "🎨")).id);
  for (const name of ["デザイン", "撮影", "会議"])
    await createCategory("project-brand", name, "📷");
  await createTask(title, ids);
  await open(page);
  await openTask(page, title);
  const dialog = page.getByRole("dialog", { name: "タスクの詳細" });
  const chip = (name: string) =>
    dialog.getByRole("button", { name, exact: true });
  await dialog
    .getByLabel("プロジェクト", { exact: true })
    .selectOption("project-brand");
  await chip("撮影").click();
  await chip("会議").click();
  await dialog.getByRole("button", { name: "新しく作る" }).click();
  await dialog.getByLabel("カテゴリの名前").fill("買い物");
  await dialog.getByRole("button", { name: "作る", exact: true }).click();
  await expect(dialog.locator(".category-over")).toContainText(
    "「買い物」は、3つを超えるため付きません",
  );
  await expect(dialog.locator(".category-missing")).toHaveCount(0);
  for (const name of ["デザイン", "撮影", "会議"])
    await expect(chip(name)).toHaveAttribute("aria-pressed", "true");
  // Which one gives way is for the user to choose.
  await chip("会議").click();
  await expect(chip("買い物")).toHaveAttribute("aria-pressed", "false");
  await chip("買い物").click();
  await expect(chip("買い物")).toHaveAttribute("aria-pressed", "true");
});

for (const colorScheme of ["light", "dark"] as const)
  test(`every color of a category reads well in the ${colorScheme} theme`, async ({
    page,
  }) => {
    const colors = [
      ...["#62866b", "#c27b61", "#6686b0"],
      ...["#a180ad", "#bf9c50", "#698e94"],
    ] as (typeof PROJECT_COLORS)[number][];
    const title = `色の確認 ${tag()}`;
    const ids: string[] = [];
    for (const [index, color] of colors.entries())
      ids.push(
        (
          await client().categories.create({
            projectId: "project-web",
            name: `カテゴリ${index}`,
            emoji: "🎨",
            color,
            operationId: crypto.randomUUID(),
          })
        ).id,
      );
    await createTask(title, [ids[0]]);
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width: 360, height: 800 });
    await open(page);
    const html = page.locator("html");
    if (colorScheme === "dark") await expect(html).toHaveClass(/dark/);
    else await expect(html).not.toHaveClass(/dark/);
    // The lowest contrast of the labels' text against their own background.
    const contrast = (labels: Locator) =>
      labels.evaluateAll((elements) => {
        const context = document.createElement("canvas").getContext("2d");
        const light = (color: string) => {
          if (!context) return 0;
          context.fillStyle = color;
          context.fillRect(0, 0, 1, 1);
          const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].map(
            (value) => {
              const part = value / 255;
              return part <= 0.04045
                ? part / 12.92
                : ((part + 0.055) / 1.055) ** 2.4;
            },
          );
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        return Math.min(
          ...elements.map((element) => {
            const style = getComputedStyle(element);
            const [low, high] = [
              light(style.color),
              light(style.backgroundColor),
            ].sort((a, b) => a - b);
            return (high + 0.05) / (low + 0.05);
          }),
        );
      });
    const label = row(page, title).locator(".category-badge");
    await expect(label).toBeVisible();
    expect(await contrast(label)).toBeGreaterThan(4.5);
    const settings = await openProjectSettings(page);
    const labels = settings.locator(".category-row .category-badge");
    await expect(labels).toHaveCount(colors.length);
    expect(await contrast(labels)).toBeGreaterThan(4.5);
    expect(
      await settings.evaluate(
        (element) => element.scrollWidth <= element.clientWidth,
      ),
    ).toBe(true);
    await settings.getByRole("button", { name: "閉じる", exact: true }).click();
    await openTask(page, title);
    const chosen = page
      .getByRole("dialog", { name: "タスクの詳細" })
      .locator(".category-options > button[aria-pressed]");
    await expect(chosen).toHaveCount(colors.length);
    expect(await contrast(chosen)).toBeGreaterThan(4.5);
  });

test("a project to copy from that runs out is not replaced by another", async ({
  page,
}) => {
  const gone = await createCategory("project-brand", "撮影", "📷");
  const left = await createCategory("project-team", "会議", "📅");
  await createCategory("project-web", "デザイン", "🎨");
  await open(page);
  const dialog = await openProjectSettings(page);
  await dialog
    .getByRole("button", { name: "ほかのプロジェクトからコピー" })
    .click();
  const source = dialog.getByLabel("コピー元のプロジェクト");
  await expect(
    dialog.getByRole("button", { name: "デザインを編集" }),
  ).toBeDisabled();
  await source.selectOption("project-brand");
  const copy = dialog.getByRole("button", { name: "コピーする" });
  await expect(copy).toBeEnabled();
  const remove = (id: string) =>
    client().categories.delete({ id, operationId: crypto.randomUUID() });
  await remove(gone.id);
  await expect(source).toHaveValue("");
  await expect(copy).toBeDisabled();
  // With nothing left to copy, the other buttons are back.
  await remove(left.id);
  await expect(source).toHaveCount(0);
  await expect(
    dialog.getByRole("button", { name: "カテゴリを作る" }),
  ).toBeVisible();
});

test("other content in the form takes a half-made category away", async ({
  page,
}) => {
  const draft = `開く下書き ${tag()}`;
  const title = `読み込み直しの確認 ${tag()}`;
  await client().drafts.save({
    projectId: "project-brand",
    fields: {
      title: draft,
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
  const { id } = await createTask(title);
  await open(page);
  await page
    .getByRole("button", { name: "タスクを追加", exact: true })
    .first()
    .click();
  let dialog = page.getByRole("dialog", { name: "新しいタスク" });
  const form = page.getByRole("group", { name: "新しいカテゴリ" });
  const begin = async () => {
    await dialog.getByRole("button", { name: "新しく作る" }).click();
    await form.getByLabel("カテゴリの名前").fill("作りかけ");
  };
  await begin();
  await dialog.getByRole("button", { name: /^下書き(（\d+件）)?$/ }).click();
  await dialog.locator(".task-draft-open", { hasText: draft }).click();
  await page.getByRole("button", { name: "保存せずに開く" }).click();
  await expect(dialog.getByLabel("タスク名")).toHaveValue(draft);
  await expect(form).toHaveCount(0);
  await dialog.getByRole("button", { name: "タスクを作成" }).click();
  await expect(dialog).toHaveCount(0);

  // The same after a conflict, when the latest content replaces the input.
  await openTask(page, title);
  dialog = page.getByRole("dialog", { name: "タスクの詳細" });
  await expect(dialog.getByLabel("タスク名")).toBeEnabled();
  const { task } = await client().tasks.get({ id });
  await client().tasks.setStatus({
    id,
    version: task.version,
    status: "in_progress",
    operationId: crypto.randomUUID(),
  });
  await dialog.getByRole("button", { name: "変更を保存" }).click();
  const reload = dialog.getByRole("button", { name: /^最新の内容を読み込む/ });
  await expect(reload).toBeEnabled();
  await begin();
  // The button is off for a moment while the task is read again, which a press
  // can fall into: press until it took effect.
  await expect(async () => {
    await reload.click({ timeout: 1000 });
    await expect(reload).toHaveCount(0, { timeout: 1000 });
  }).toPass({ timeout: 10000 });
  await expect(form).toHaveCount(0);
  await dialog.getByRole("button", { name: "変更を保存" }).click();
  await expect(dialog).toHaveCount(0);
});

test("a category still being made does not change a draft opened meanwhile", async ({
  page,
}) => {
  const draft = `先に開く下書き ${tag()}`;
  const { id } = await createCategory("project-web", "デザイン", "🎨");
  await client().drafts.save({
    projectId: "project-web",
    fields: {
      title: draft,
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
      categoryIds: [id],
    },
    operationId: crypto.randomUUID(),
  });
  await open(page);
  await page
    .getByRole("button", { name: "タスクを追加", exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog", { name: "新しいタスク" });
  const hold = async (path: string) => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(path, async (route) => {
      await held;
      await route.continue();
    });
    return () => release();
  };
  const releaseDraft = await hold("**/api/rpc/drafts/get");
  const releaseCategory = await hold("**/api/rpc/categories/create");
  await dialog.getByRole("button", { name: /^下書き(（\d+件）)?$/ }).click();
  const reading = page.waitForRequest("**/api/rpc/drafts/get");
  await dialog.locator(".task-draft-open", { hasText: draft }).click();
  await reading;
  await dialog.getByRole("button", { name: "新しく作る" }).click();
  await dialog.getByLabel("カテゴリの名前").fill("連絡");
  const making = page.waitForRequest("**/api/rpc/categories/create");
  await dialog.getByRole("button", { name: "作って付ける" }).click();
  await making;
  releaseDraft();
  await expect(dialog.getByLabel("タスク名")).toHaveValue(draft);
  releaseCategory();
  const chip = (name: string) =>
    dialog.getByRole("button", { name, exact: true });
  await expect(chip("連絡")).toHaveAttribute("aria-pressed", "false");
  await expect(chip("デザイン")).toHaveAttribute("aria-pressed", "true");
  await dialog.getByRole("button", { name: "タスクを作成" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row(page, draft).locator(".category-badge")).toHaveText(
    "🎨デザイン",
  );
});

test("one category is edited at a time, and its deletion elsewhere is told", async ({
  page,
}) => {
  const { id } = await createCategory("project-web", "デザイン", "🎨");
  await createCategory("project-web", "買い物", "🛒");
  await open(page);
  const dialog = await openProjectSettings(page);
  const other = dialog.getByRole("button", { name: "買い物を編集" });
  await dialog.getByRole("button", { name: "デザインを編集" }).click();
  await expect(other).toBeDisabled();
  await expect(
    dialog.getByRole("button", { name: "カテゴリを作る" }),
  ).toBeDisabled();
  await client().categories.delete({ id, operationId: crypto.randomUUID() });
  await expect(
    dialog.getByText("編集していたカテゴリは、ほかの参加者が削除しました"),
  ).toBeVisible();
  await expect(other).toBeEnabled();
});

test("a category changed elsewhere while it is edited is not overwritten", async ({
  page,
}) => {
  const { id } = await createCategory("project-web", "デザイン", "🎨");
  await open(page);
  const dialog = await openProjectSettings(page);
  await dialog.getByRole("button", { name: "デザインを編集" }).click();
  const form = dialog.getByRole("group", { name: "カテゴリを編集" });
  await form.getByLabel("カテゴリの名前").fill("こちらの変更");
  await client("demo-member").categories.update({
    id,
    version: 1,
    name: "ほかの人の変更",
    emoji: "🎨",
    color: "#6686b0",
    operationId: crypto.randomUUID(),
  });
  // The first refusal reads the list again; the second must still be one.
  const save = form.getByRole("button", { name: "保存する" });
  for (let attempt = 0; attempt < 2; attempt++) {
    await Promise.all([
      page.waitForResponse("**/api/rpc/categories/update"),
      save.click(),
    ]);
    await expect(form.getByRole("alert")).toContainText("別の端末で更新");
    await expect(save).toBeEnabled();
  }
  await form.getByRole("button", { name: "やめる" }).click();
  await expect(dialog.locator(".category-row .category-name")).toHaveText([
    "ほかの人の変更",
  ]);
});

test("the project's categories are sorted, changed, copied and deleted", async ({
  page,
}) => {
  const title = `削除の確認 ${tag()}`;
  const design = await createCategory("project-web", "デザイン", "🎨");
  const shop = await createCategory("project-web", "買い物", "🛒");
  await createCategory("project-brand", "連絡", "📞");
  await createCategory("project-brand", "デザイン", "🎬");
  const task = await createTask(title, [design.id, shop.id]);
  await open(page);
  const dialog = await openProjectSettings(page);
  const names = dialog.locator(".category-row .category-name");
  await expect(names).toHaveText(["デザイン", "買い物"]);

  const down = dialog.getByRole("button", { name: "デザインを下へ移動" });
  await down.click();
  await expect(names).toHaveText(["買い物", "デザイン"]);
  await expect(
    dialog.getByText("「デザイン」を2番目に移動しました"),
  ).toBeVisible();
  // At the end of the list the focus goes to the button that still works.
  const up = dialog.getByRole("button", { name: "デザインを上へ移動" });
  await expect(up).toBeFocused();
  await up.press("Enter");
  await expect(names).toHaveText(["デザイン", "買い物"]);
  // The same order as before the first move is saved again, not replayed.
  await dialog.getByRole("button", { name: "デザインを下へ移動" }).click();
  await expect(names).toHaveText(["買い物", "デザイン"]);
  await expect
    .poll(async () =>
      (await client().snapshot({})).categories
        ?.filter(({ projectId }) => projectId === "project-web")
        .map(({ name }) => name),
    )
    .toEqual(["買い物", "デザイン"]);

  // Pressing on while the order is being saved counts too.
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/rpc/categories/reorder", async (route) => {
    await held;
    await route.continue();
  });
  await dialog.getByRole("button", { name: "デザインを上へ移動" }).click();
  await expect(names).toHaveText(["デザイン", "買い物"]);
  await dialog.getByRole("button", { name: "デザインを下へ移動" }).click();
  release();
  await expect(
    dialog.getByText("「デザイン」を2番目に移動しました"),
  ).toBeVisible();
  await expect(names).toHaveText(["買い物", "デザイン"]);
  await page.unroute("**/api/rpc/categories/reorder");

  await dialog.getByRole("button", { name: "買い物を編集" }).click();
  const form = dialog.getByRole("group", { name: "カテゴリを編集" });
  await form.getByLabel("カテゴリの名前").fill("ﾃﾞｻﾞｲﾝ");
  await form.getByRole("button", { name: "保存する" }).click();
  await expect(form.getByRole("alert")).toHaveText(
    "同じ名前のカテゴリがすでにあります",
  );
  await form.getByRole("button", { name: /^カテゴリの絵文字を選択/ }).click();
  await form.getByRole("button", { name: "絵文字 🎨", exact: true }).click();
  await expect(form.getByText(/「デザイン」で使用中です/)).toBeVisible();
  // Escape leaves the form, never the settings around it.
  await form.getByLabel("カテゴリの名前").fill("仕入れ");
  await form.getByRole("button", { name: "保存する" }).click();
  await expect(names).toHaveText(["仕入れ", "デザイン"]);
  await dialog.getByRole("button", { name: "仕入れを編集" }).click();
  await form.getByLabel("カテゴリの名前").press("Escape");
  await expect(form).toHaveCount(0);
  await expect(dialog).toBeVisible();

  await dialog
    .getByRole("button", { name: "ほかのプロジェクトからコピー" })
    .click();
  await dialog
    .getByLabel("コピー元のプロジェクト")
    .selectOption("project-brand");
  await dialog.getByRole("button", { name: "コピーする" }).click();
  await expect(
    dialog.getByText(/から1個のカテゴリをコピーしました$/),
  ).toBeVisible();
  await expect(names).toHaveText(["仕入れ", "デザイン", "連絡"]);

  await dialog.getByRole("button", { name: "デザインを削除" }).click();
  const confirm = page.getByRole("dialog", { name: "カテゴリを削除" });
  await expect(confirm.getByText(/^タスクは消えません/)).toBeVisible();
  await confirm.getByRole("button", { name: "カテゴリを削除する" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(names).toHaveText(["仕入れ", "連絡"]);
  expect((await client().tasks.get({ id: task.id })).task.categoryIds).toEqual([
    shop.id,
  ]);
});

test("a member who is not the host can add a category but not delete one", async ({
  page,
}) => {
  await createCategory("project-web", "デザイン", "🎨");
  await open(page, "demo-member");
  const dialog = await openProjectSettings(page);
  await expect(dialog.locator(".category-row")).toHaveCount(1);
  await expect(
    dialog.getByRole("button", { name: "デザインを削除" }),
  ).toHaveCount(0);
  await dialog.getByRole("button", { name: "カテゴリを作る" }).click();
  await dialog.getByLabel("カテゴリの名前").fill("連絡");
  await dialog.getByRole("button", { name: "作る", exact: true }).click();
  await expect(dialog.getByText("「連絡」を作りました")).toBeVisible();
  await expect(dialog.locator(".category-row")).toHaveCount(2);
});

test("a recurring task's categories go to the tasks it adds from now on", async ({
  page,
}) => {
  const title = `定期の確認 ${tag()}`;
  const { id } = await createCategory("project-web", "連絡", "📞");
  await client().tasks.create({
    title,
    projectId: "project-web",
    dueDate: new Date(Date.now() + 86400000).toISOString().slice(0, 10),
    recurrence: { unit: "month", interval: 1, advanceDays: 1 },
    operationId: crypto.randomUUID(),
  });
  await open(page);
  await page.getByRole("button", { name: "設定", exact: true }).click();
  await page
    .getByRole("button", { name: "定期タスクの管理", exact: true })
    .click();
  const manager = page.getByRole("dialog", { name: "定期タスクの管理" });
  const item = manager.locator(".recurring-item").filter({ hasText: title });
  await item.getByRole("button", { name: "編集", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "定期タスクを編集" });
  await editor.getByRole("button", { name: "連絡", exact: true }).click();
  await editor.getByRole("button", { name: "保存する", exact: true }).click();
  await expect(editor).toHaveCount(0);
  const { tasks } = await client().recurringTasks.list({});
  const saved = tasks.find(({ template }) => template.title === title);
  expect(saved?.template.categoryIds).toEqual([id]);
  await client().recurringTasks.delete({
    id: saved?.id ?? "",
    version: saved?.version ?? 1,
    operationId: crypto.randomUUID(),
  });
});
