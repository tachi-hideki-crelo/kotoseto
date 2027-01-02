import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { expect, type Locator, type Page, test } from "@playwright/test";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import { DEFAULT_LAYOUT, type Layout } from "../packages/shared/src/index";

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
const operationId = () => crypto.randomUUID();
const date = "2026-10-20";
let original: Layout;
let created: string[];
let ids: Record<"webDesign" | "webShop" | "brandDesign", string>;

async function saveLayout(layout: Layout) {
  const { layoutVersion } = await client().snapshot({});
  await client().layout.save({
    workspaceId: "workspace-main",
    version: layoutVersion,
    layout,
    operationId: operationId(),
  });
}
async function createTask(
  title: string,
  projectId: string,
  categoryIds: string[],
) {
  const { id } = await client().tasks.create({
    title,
    projectId,
    categoryIds,
    dueDate: date,
    operationId: operationId(),
  });
  created.push(id);
}
async function clearCategories() {
  const { categories = [] } = await client().snapshot({});
  for (const { id } of categories)
    await client().categories.delete({ id, operationId: operationId() });
}
async function open(page: Page, path = "/") {
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: "demo-owner",
      url: test.info().project.use.baseURL ?? "http://127.0.0.1:8788",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.goto(path);
  await expect(page.locator(".view-panel").first()).toBeVisible();
}
const list = (page: Page) => page.getByRole("region", { name: "絞る一覧" });
const titles = (page: Page) =>
  list(page).locator(".task-row .task-name > span:first-child");
async function openSettings(page: Page) {
  await list(page).getByRole("button", { name: "絞る一覧の表示設定" }).click();
  return page.getByRole("dialog", { name: "ビューの設定" });
}
const choices = (dialog: Locator) =>
  dialog.getByRole("group", { name: "カテゴリ", exact: true });
async function save(dialog: Locator) {
  await dialog.getByRole("button", { name: "設定を保存" }).click();
  await expect(dialog).toHaveCount(0);
}

test.beforeEach(async () => {
  created = [];
  original = (await client().snapshot({})).layout;
  await clearCategories();
  const make = async (projectId: string, name: string, emoji: string) =>
    (
      await client().categories.create({
        projectId,
        name,
        emoji,
        color: "#6686b0",
        operationId: operationId(),
      })
    ).id;
  ids = {
    webDesign: await make("project-web", "デザイン", "🎨"),
    webShop: await make("project-web", "買い物", "🛒"),
    brandDesign: await make("project-brand", "ﾃﾞｻﾞｲﾝ", "🎬"),
  };
  await createTask("絞り込みA", "project-web", [ids.webDesign]);
  await createTask("絞り込みB", "project-web", [ids.webDesign, ids.webShop]);
  await createTask("絞り込みC", "project-brand", [ids.brandDesign]);
  await createTask("絞り込みD", "project-web", []);
  await saveLayout({
    ...DEFAULT_LAYOUT,
    views: [
      { ...DEFAULT_LAYOUT.views[0], id: "list", title: "絞る一覧", width: 3 },
      {
        ...DEFAULT_LAYOUT.views[1],
        id: "calendar",
        title: "絞るカレンダー",
        categoryIds: [ids.webShop],
      },
    ],
  });
});
test.afterEach(async () => {
  for (const id of created) {
    const { task } = await client().tasks.get({ id });
    await client().tasks.delete({
      id,
      version: task.version,
      operationId: operationId(),
    });
  }
  await clearCategories();
  await saveLayout(original);
});

test("a view shows the tasks of the chosen categories, of every project", async ({
  page,
}) => {
  await open(page);
  let dialog = await openSettings(page);
  // One choice for the name both projects have, looking like the first's.
  await expect(choices(dialog).locator("label")).toHaveText([
    "🎨 デザイン",
    "🛒 買い物",
    "カテゴリなし",
  ]);
  await choices(dialog).getByLabel("🎨 デザイン").check();
  await save(dialog);
  await expect(titles(page)).toHaveText([
    "絞り込みA",
    "絞り込みB",
    "絞り込みC",
  ]);
  const saved = (await client().snapshot({})).layout.views[0];
  expect([...(saved.categoryIds ?? [])].sort()).toEqual(
    [ids.webDesign, ids.brandDesign].sort(),
  );

  // Any of them is enough, and "none" can be one of them.
  await page.reload();
  dialog = await openSettings(page);
  await expect(choices(dialog).getByLabel("🎨 デザイン")).toBeChecked();
  await choices(dialog).getByLabel("🎨 デザイン").uncheck();
  await choices(dialog).getByLabel("🛒 買い物").check();
  await choices(dialog).getByLabel("カテゴリなし").check();
  await save(dialog);
  await expect(titles(page).filter({ hasText: "絞り込みB" })).toHaveCount(1);
  await expect(titles(page).filter({ hasText: "絞り込みD" })).toHaveCount(1);
  await expect(titles(page).filter({ hasText: /絞り込み[AC]/ })).toHaveCount(0);

  // Taking the filter away is saved as well.
  dialog = await openSettings(page);
  await choices(dialog).getByRole("button", { name: "すべて" }).click();
  await save(dialog);
  await page.reload();
  await expect(titles(page).filter({ hasText: /絞り込み[A-D]/ })).toHaveCount(
    4,
  );
});

test("a project without the chosen category shows why it is empty", async ({
  page,
}) => {
  const layout = (await client().snapshot({})).layout;
  await saveLayout({
    ...layout,
    views: layout.views.map((view) =>
      view.id === "list" ? { ...view, categoryIds: [ids.webShop] } : view,
    ),
  });
  await open(page, "/?project=project-brand");
  await expect(
    list(page).getByText("「買い物」で絞り込んでいます"),
  ).toBeVisible();
  await expect(titles(page)).toHaveCount(0);
  // A search may be the reason as well, so the filter is not blamed.
  const search = page.getByRole("textbox", { name: "タスクを検索" });
  await search.fill("ぞぞぞ");
  await expect(list(page).getByText(/で絞り込んでいます$/)).toHaveCount(0);
  await search.fill("");
  let dialog = await openSettings(page);
  const elsewhere = choices(dialog).getByLabel(
    "🛒 買い物（選んだプロジェクトに無し）",
  );
  await expect(elsewhere).toBeChecked();
  // Saved untouched, it stays for the pages that have it.
  await save(dialog);
  expect((await client().snapshot({})).layout.views[0].categoryIds).toEqual([
    ids.webShop,
  ]);
  dialog = await openSettings(page);
  await elsewhere.uncheck();
  // Still there to be put back until the settings close.
  await expect(elsewhere).not.toBeChecked();
  await save(dialog);
  dialog = await openSettings(page);
  await expect(elsewhere).toHaveCount(0);
  await dialog.getByRole("button", { name: "閉じる", exact: true }).click();
  await expect(titles(page).filter({ hasText: "絞り込みC" })).toHaveCount(1);
});

test("a task added from a filtered view starts with its category", async ({
  page,
}) => {
  await open(page);
  const layout = (await client().snapshot({})).layout;
  const only = await client().categories.create({
    projectId: "project-brand",
    name: "撮影",
    emoji: "📷",
    color: "#c27b61",
    operationId: operationId(),
  });
  await saveLayout({
    ...layout,
    views: layout.views.map((view) =>
      view.id === "list" ? { ...view, categoryIds: [only.id] } : view,
    ),
  });
  await page.reload();
  await expect(
    list(page).getByText("「撮影」で絞り込んでいます"),
  ).toBeVisible();
  await list(page).getByRole("button", { name: "タスクを追加" }).click();
  const dialog = page.getByRole("dialog", { name: "新しいタスク" });
  await expect(dialog.getByLabel("プロジェクト", { exact: true })).toHaveValue(
    "project-brand",
  );
  await expect(
    dialog.getByRole("button", { name: "撮影", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  // Untouched, it closes without a question and leaves nothing behind.
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page
    .getByRole("button", { name: "タスクを追加", exact: true })
    .first()
    .click();
  await expect(
    dialog.locator('.category-options > button[aria-pressed="true"]'),
  ).toHaveCount(0);
});

test("a day of a filtered calendar lists the same tasks", async ({ page }) => {
  await open(page);
  const calendar = page.getByRole("region", { name: "絞るカレンダー" });
  while (
    !(await calendar.locator(`.fc-daygrid-day[data-date="${date}"]`).count())
  )
    await calendar.getByRole("button", { name: /前/ }).first().click();
  await calendar
    .getByRole("button", { name: `${date}のタスクを見る`, exact: true })
    .click();
  const day = page.getByRole("dialog");
  await expect(day.locator(".summary-detail-task strong")).toHaveText([
    "絞り込みB",
  ]);
  await day.getByRole("button", { name: "この日にタスクを追加" }).click();
  const dialog = page.getByRole("dialog", { name: "新しいタスク" });
  await expect(
    dialog.getByRole("button", { name: "買い物", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
});

test("more categories than a view can keep are refused in words", async ({
  page,
}) => {
  const limit = 200;
  const many = Array.from({ length: limit + 1 }, (_, n) => ({
    id: `many-${n}`,
    projectId: "project-web",
    name: `多い${n}`,
    emoji: "🎨",
    color: "#6686b0",
    position: n,
    version: 1,
  }));
  await page.route("**/api/rpc/snapshot", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.json.categories = many;
    body.json.layout.views[0].categoryIds = many
      .slice(0, limit)
      .map(({ id }) => id);
    await route.fulfill({ response, json: body });
  });
  await open(page);
  const dialog = await openSettings(page);
  const choice = (n: number) =>
    choices(dialog).getByLabel(`🎨 多い${n}`, { exact: true });
  await choice(limit).click();
  await expect(dialog.getByRole("alert")).toHaveText(
    /^カテゴリは200種類まで選べます/,
  );
  await expect(choice(limit)).not.toBeChecked();
  await expect(choice(limit - 1)).toBeChecked();
  await choice(0).uncheck();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await choice(limit).check();
  await expect(choice(limit)).toBeChecked();
});
