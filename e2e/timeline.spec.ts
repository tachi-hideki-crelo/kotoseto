import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { expect, type Page, test } from "@playwright/test";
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
let original: Layout, projectId: string;
async function saveLayout(layout: Layout) {
  const snapshot = await client().snapshot();
  await client().layout.save({
    workspaceId: "workspace-main",
    version: snapshot.layoutVersion,
    layout,
    operationId: crypto.randomUUID(),
  });
}
test.beforeEach(async ({ page }) => {
  original = (await client().snapshot()).layout;
  projectId = (
    await client().projects.create({
      workspaceId: "workspace-main",
      name: `期間テスト ${crypto.randomUUID().slice(0, 6)}`,
      color: "#6686b0",
      emoji: "📅",
      operationId: crypto.randomUUID(),
    })
  ).id;
  await saveLayout({ ...DEFAULT_LAYOUT, theme: "light" });
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: "demo-owner",
      url: test.info().project.use.baseURL ?? "http://127.0.0.1:8827",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.clock.install({ time: new Date("2026-12-15T03:00:00Z") });
  await page.goto(`/?project=${projectId}`);
});
test.afterEach(async () => {
  await saveLayout(original);
});
async function chooseDate(page: Page, label: string, date: string) {
  await page.getByLabel(label, { exact: true }).click();
  const dialog = page.getByRole("dialog", {
    name: `${label}を選択`,
    exact: true,
  });
  if (date.startsWith("2027-01"))
    await dialog.getByRole("button", { name: "次の月", exact: true }).click();
  await dialog
    .getByRole("button", {
      name: `${Number(date.slice(0, 4))}年${Number(date.slice(5, 7))}月${Number(date.slice(8))}日`,
      exact: true,
    })
    .click();
}
async function addTimeline(page: Page) {
  await page.getByRole("button", { name: "ビューを追加", exact: true }).click();
  await page
    .locator(".view-add-menu")
    .getByRole("button", { name: "タイムライン", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "ビューの設定",
    exact: true,
  });
  await dialog.getByRole("button", { name: "設定を保存", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "タイムライン", exact: true }),
  ).toBeVisible();
}
test("start dates validate, save and reopen alongside deadlines", async ({
  page,
}) => {
  const title = `開始日 ${crypto.randomUUID()}`;
  await page
    .getByRole("button", { name: "タスクを追加", exact: true })
    .first()
    .click();
  await page.getByLabel("タスク名", { exact: true }).fill(title);
  await page.getByLabel("開始", { exact: true }).selectOption("date");
  await chooseDate(page, "開始の日付", "2026-12-16");
  await page.getByLabel("期限", { exact: true }).selectOption("date");
  await chooseDate(page, "期限の日付", "2026-12-15");
  await page.getByRole("button", { name: "タスクを作成", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("期限は開始以降");
  await chooseDate(page, "開始の日付", "2026-12-14");
  await page.getByRole("button", { name: "タスクを作成", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page
    .locator(".task-row")
    .filter({ hasText: title })
    .getByText(title, { exact: true })
    .click();
  await expect(page.getByLabel("開始の日付", { exact: true })).toHaveValue(
    "2026-12-14",
  );
  await expect(page.getByLabel("期限の日付", { exact: true })).toHaveValue(
    "2026-12-15",
  );
});
test("timeline clips cross-year bars, opens details, completes tasks and persists views", async ({
  page,
}) => {
  const title = `年またぎ ${crypto.randomUUID()}`;
  await client().tasks.create({
    projectId,
    title,
    startDate: "2026-12-30",
    startAt: null,
    dueDate: "2027-01-04",
    dueAt: null,
    operationId: crypto.randomUUID(),
  });
  await page.reload();
  await addTimeline(page);
  const timeline = page.getByRole("region", {
    name: "タイムライン",
    exact: true,
  });
  const bar = timeline.locator(".timeline-bar").filter({ hasText: title });
  await expect(bar).toHaveCSS("grid-column-start", "30");
  await expect(bar).toHaveCSS("grid-column-end", "span 2");
  const track = timeline.locator(".timeline-track");
  expect(await track.evaluate((node) => node.children.length)).toBe(32);
  await timeline
    .getByRole("button", { name: "タイムラインの次の月", exact: true })
    .click();
  await expect(bar).toHaveCSS("grid-column-start", "1");
  await expect(bar).toHaveCSS("grid-column-end", "span 4");
  await bar.click();
  await expect(page.getByLabel("開始の日付", { exact: true })).toHaveValue(
    "2026-12-30",
  );
  await page.keyboard.press("Escape");
  await timeline
    .getByRole("button", { name: `${title}を完了にする`, exact: true })
    .click();
  await expect(
    timeline.getByRole("button", {
      name: `${title}を未着手に戻す`,
      exact: true,
    }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.reload();
  await expect(
    page.getByRole("region", { name: "タイムライン", exact: true }),
  ).toBeVisible();
});
test("phone timeline scrolls within its panel and opens undated task details", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 844 });
  const title = `日付未設定 ${crypto.randomUUID()}`;
  await client().tasks.create({
    projectId,
    title,
    operationId: crypto.randomUUID(),
  });
  await page.reload();
  await addTimeline(page);
  const timeline = page.getByRole("region", {
    name: "タイムライン",
    exact: true,
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  expect(
    await timeline
      .locator(".timeline-scroll")
      .evaluate((node) => node.scrollWidth > node.clientWidth),
  ).toBe(true);
  await timeline.getByText("日付未設定のタスク · 1件", { exact: true }).click();
  await timeline.getByText(title, { exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "タスクの詳細", exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel("開始", { exact: true })).toHaveValue("none");
});
test("timed start and deadline retain exact seconds when only the title changes", async ({
  page,
}) => {
  const title = `日時の保持 ${crypto.randomUUID()}`;
  const time = "2026-12-15T01:30:45.500Z";
  const result = await client().tasks.create({
    projectId,
    title,
    startDate: null,
    startAt: time,
    dueDate: null,
    dueAt: time,
    operationId: crypto.randomUUID(),
  });
  await page.reload();
  await page
    .locator(".task-row")
    .filter({ hasText: title })
    .getByText(title, { exact: true })
    .click();
  await expect(
    page.getByLabel("開始の時刻（日本時間）", { exact: true }),
  ).toHaveValue("10:30");
  await page.getByLabel("タスク名", { exact: true }).fill(`${title} 編集`);
  await page.getByRole("button", { name: "変更を保存", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect((await client().tasks.get({ id: result.id })).task).toMatchObject({
    startAt: time,
    dueAt: time,
  });
});
