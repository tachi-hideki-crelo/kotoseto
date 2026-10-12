import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { expect, test } from "@playwright/test";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import {
  DEFAULT_LAYOUT,
  type Layout,
  recurrenceDates,
  tokyoDate,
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
      name: `定期テスト ${crypto.randomUUID().slice(0, 6)}`,
      color: "#6686b0",
      operationId: crypto.randomUUID(),
    })
  ).id;
  await saveLayout({ ...DEFAULT_LAYOUT, theme: "light" });
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: "demo-owner",
      url: test.info().project.use.baseURL ?? "http://127.0.0.1:8788",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.goto(`/?project=${projectId}`);
});
test.afterEach(async () => {
  await saveLayout(original);
});

test("registration immediately shows every task whose automatic addition date has arrived", async ({
  page,
}) => {
  const title = `2日ごとの確認 ${crypto.randomUUID().slice(0, 8)}`;
  const today = tokyoDate();
  const day = (offset: number) =>
    new Date(Date.parse(`${today}T00:00:00Z`) + offset * 86400000)
      .toISOString()
      .slice(0, 10);
  const dueDate = day(2);
  await page
    .getByRole("button", { name: "タスクを追加", exact: true })
    .first()
    .click();
  await page.getByLabel("タスク名", { exact: true }).fill(title);
  await page.getByLabel("定期タスクにする", { exact: true }).check();
  await page.getByLabel("繰り返しの単位", { exact: true }).selectOption("day");
  await page.getByLabel("繰り返し間隔の数", { exact: true }).fill("2");
  await page.getByLabel("期限の日付", { exact: true }).click();
  await page
    .getByRole("dialog", { name: "期限の日付を選択", exact: true })
    .getByRole("button", {
      name: `${Number(dueDate.slice(0, 4))}年${Number(dueDate.slice(5, 7))}月${Number(dueDate.slice(8, 10))}日`,
      exact: true,
    })
    .click();
  await page.getByLabel("期限の何日前に追加", { exact: true }).fill("7");
  await page.getByRole("button", { name: "タスクを作成", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.locator(".task-row").filter({ hasText: title }),
  ).toHaveCount(3);
  // Both platforms receive the already-created occurrences from the shared API.
  for (const platform of ["web", "mobile"] as const) {
    const snapshot = await client().snapshot({ platform });
    expect(
      snapshot.tasks
        .filter((task) => task.projectId === projectId && task.title === title)
        .map((task) => task.dueDate)
        .sort(),
    ).toEqual([day(2), day(4), day(6)]);
  }
  const series = (await client().recurringTasks.list({ projectId })).tasks[0];
  expect(series).toMatchObject({ nextOccurrence: 3, nextAddDate: day(1) });
  await page.reload();
  await expect(
    page.locator(".task-row").filter({ hasText: title }),
  ).toHaveCount(3);
  await page.screenshot({
    path: "output/recurring-catchup/2026-10-12/daily-catchup.png",
    fullPage: true,
  });
});

test("monthly tasks create immediately, show the next addition and persist pause/resume", async ({
  page,
}) => {
  const title = `毎月の確認 ${crypto.randomUUID().slice(0, 8)}`;
  const day = `${tokyoDate().slice(0, 7)}-01`;
  const next = recurrenceDates(
    { dueDate: day },
    { unit: "month", interval: 1, advanceDays: 1 },
    1,
  );
  if (!next) throw new Error("Missing test next date");
  await page
    .getByRole("button", { name: "タスクを追加", exact: true })
    .first()
    .click();
  await page.getByLabel("タスク名", { exact: true }).fill(title);
  await page.getByLabel("定期タスクにする", { exact: true }).check();
  await expect(page.getByLabel("期限", { exact: true })).toHaveValue("date");
  await page.getByLabel("期限の日付", { exact: true }).click();
  await page
    .getByRole("dialog", { name: "期限の日付を選択", exact: true })
    .getByRole("button", {
      name: `${Number(day.slice(0, 4))}年${Number(day.slice(5, 7))}月1日`,
      exact: true,
    })
    .click();
  await page.getByLabel("期限の何日前に追加", { exact: true }).fill("1");
  await expect(page.locator(".recurrence-fields")).toContainText(
    `追加予定：${next.addDate.replaceAll("-", "/")}`,
  );
  await page.getByRole("button", { name: "タスクを作成", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(
    page.locator(".task-row").filter({ hasText: title }),
  ).toHaveCount(1);
  const record = (await client().recurringTasks.list({ projectId })).tasks[0];
  expect(record.rule).toEqual({ unit: "month", interval: 1, advanceDays: 1 });
  await page
    .getByRole("button", { name: "設定とアカウント", exact: true })
    .click();
  await page
    .getByRole("button", { name: "定期タスクの管理", exact: true })
    .click();
  const manager = page.getByRole("dialog", {
    name: "定期タスクの管理",
    exact: true,
  });
  await manager
    .getByLabel("プロジェクト", { exact: true })
    .selectOption(projectId);
  const item = manager.locator(".recurring-item").filter({ hasText: title });
  await expect(item).toContainText(`追加日：${next.addDate}`);
  await item.getByRole("button", { name: "停止する", exact: true }).click();
  await expect(item).toContainText("停止中");
  await page.reload();
  await page
    .getByRole("button", { name: "設定とアカウント", exact: true })
    .click();
  await page
    .getByRole("button", { name: "定期タスクの管理", exact: true })
    .click();
  await item.getByRole("button", { name: "再開する", exact: true }).click();
  await expect(item).toContainText("自動追加中");
  await page.keyboard.press("Escape");
  await page.locator(".task-row").filter({ hasText: title }).click();
  await expect(page.getByRole("dialog")).toContainText("編集はこのタスクだけ");
  await expect(page.getByLabel("定期タスクにする")).toHaveCount(0);
});

test("supports custom day/week/month intervals and fixes the annual interval to one", async ({
  page,
}) => {
  await page
    .getByRole("button", { name: "タスクを追加", exact: true })
    .first()
    .click();
  await page
    .getByLabel("タスク名", { exact: true })
    .fill(`隔週 ${crypto.randomUUID().slice(0, 8)}`);
  await page.getByLabel("定期タスクにする", { exact: true }).check();
  const count = page.getByLabel("繰り返し間隔の数", { exact: true });
  const units = page.getByLabel("繰り返しの単位", { exact: true });
  await units.selectOption("day");
  await count.fill("3");
  await units.selectOption("week");
  await expect(count).toHaveValue("3");
  await units.selectOption("year");
  await expect(count).toHaveValue("1");
  await expect(count).toBeDisabled();
  await units.selectOption("week");
  await count.fill("2");
  await page.getByLabel("期限の日付", { exact: true }).click();
  await page.getByRole("button", { name: "今日を選ぶ", exact: true }).click();
  await page.getByLabel("期限の何日前に追加", { exact: true }).fill("3");
  await page.getByRole("button", { name: "タスクを作成", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(
    (await client().recurringTasks.list({ projectId })).tasks[0].rule,
  ).toEqual({ unit: "week", interval: 2, advanceDays: 3 });
});
