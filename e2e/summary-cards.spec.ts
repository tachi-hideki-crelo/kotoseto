import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { expect, type Page, test } from "@playwright/test";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import {
  DEFAULT_SUMMARY_CARDS,
  SUMMARY_CARD_IDS,
  type SummaryCard,
} from "../packages/shared/src/index";

const labels: Record<SummaryCard, string> = {
  all: "すべてのタスク",
  today: "今日が期限",
  upcoming: "３日以内",
  overdue: "期限切れ",
  completed: "完了したタスク",
  progress: "チームの進捗",
  todo: "未着手",
  in_progress: "進行中",
};
const screenshots = "output/summary-status/2026-10-12/web-cards";

async function login(page: Page, user = "demo-owner", project = "project-web") {
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: user,
      url: test.info().project.use.baseURL ?? "http://127.0.0.1:8788",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.goto(`/?project=${project}`);
  await expect(
    page.getByRole("button", { name: "表示するカード", exact: true }),
  ).toBeVisible();
}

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

async function choose(page: Page, selected: readonly SummaryCard[]) {
  await page
    .getByRole("button", { name: "表示するカード", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "表示するカード",
    exact: true,
  });
  for (const id of SUMMARY_CARD_IDS)
    await dialog
      .getByRole("checkbox", { name: labels[id], exact: true })
      .setChecked(selected.includes(id));
  return dialog;
}

async function saveChoice(page: Page, selected: readonly SummaryCard[]) {
  const dialog = await choose(page, selected);
  await dialog.getByRole("button", { name: "保存する", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".overview-item")).toHaveCount(selected.length);
  for (const id of selected)
    await expect(page.locator(`.overview-${id}`)).toBeVisible();
}

async function noOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  if (await page.getByRole("dialog").count())
    expect(
      await page
        .getByRole("dialog")
        .evaluate((element) => element.scrollWidth <= element.clientWidth),
    ).toBe(true);
}

test("summary card choices persist across reloads and devices and stay personal", async ({
  page,
  browser,
}) => {
  await login(page);
  await expect(page.locator(".overview-item")).toHaveCount(
    DEFAULT_SUMMARY_CARDS.length,
  );
  const selected: SummaryCard[] = ["upcoming", "overdue", "completed"];
  await saveChoice(page, selected);
  await page.reload();
  await expect(page.locator(".overview-item")).toHaveCount(3);
  const anotherContext = await browser.newContext();
  const anotherDevice = await anotherContext.newPage();
  const memberContext = await browser.newContext();
  const member = await memberContext.newPage();
  try {
    await login(anotherDevice);
    await expect(anotherDevice.locator(".overview-item")).toHaveCount(3);
    for (const id of selected)
      await expect(anotherDevice.locator(`.overview-${id}`)).toBeVisible();
    await login(member, "demo-member");
    await expect(member.locator(".overview-item")).toHaveCount(
      DEFAULT_SUMMARY_CARDS.length,
    );
    await expect(member.locator(".overview-upcoming")).toHaveCount(0);
    await expect(member.locator(".overview-overdue")).toHaveCount(0);
    await saveChoice(page, DEFAULT_SUMMARY_CARDS);
  } finally {
    await anotherContext.close();
    await memberContext.close();
  }
});

test("summary counts respect the selected project, due dates and passing time", async ({
  page,
}) => {
  const now = new Date("2026-10-10T05:00:00Z");
  await page.clock.install({ time: now });
  const api = client();
  const project = await api.projects.create({
    workspaceId: "workspace-main",
    name: "カード表示の確認",
    description: "期限別のタスク数を確認します。",
    color: "#a180ad",
    operationId: crypto.randomUUID(),
  });
  const fields = {
    title: "",
    description: "",
    status: "todo" as const,
    priority: "none" as const,
    assigneeId: null,
    dueDate: null,
    dueAt: null,
    attachmentIds: [],
  };
  const fixtures = [
    { title: "本日期限", dueDate: "2026-10-10", assigneeId: "demo-owner" },
    {
      title: "明日期限",
      dueDate: "2026-10-11",
      assigneeId: "demo-owner",
      status: "in_progress" as const,
    },
    { title: "2日後期限", dueDate: "2026-10-12" },
    { title: "3日後期限", dueDate: "2026-10-13" },
    { title: "4日後期限", dueDate: "2026-10-14", assigneeId: "demo-owner" },
    {
      title: "昨日から未完了",
      dueDate: "2026-10-09",
      assigneeId: "demo-owner",
    },
    {
      title: "期限を過ぎたが完了済み",
      dueDate: "2026-10-09",
      status: "done" as const,
      assigneeId: "demo-owner",
    },
    {
      title: "3日後期限で完了済み",
      dueDate: "2026-10-13",
      status: "done" as const,
    },
    { title: "期限なし", status: "in_progress" as const },
    {
      title: "本日の時刻付き期限を超過",
      dueAt: "2026-10-10T04:00:00Z",
      assigneeId: "demo-owner",
    },
    { title: "30秒後の時刻付き期限", dueAt: "2026-10-10T05:00:30Z" },
  ];
  for (const fixture of fixtures)
    await api.tasks.create({
      ...fields,
      ...fixture,
      projectId: project.id,
      operationId: crypto.randomUUID(),
    });
  await login(page, "demo-owner", project.id);
  await saveChoice(page, SUMMARY_CARD_IDS);
  for (const [id, count] of Object.entries({
    all: 11,
    today: 3,
    upcoming: 3,
    overdue: 2,
    completed: 2,
    todo: 7,
    in_progress: 2,
  }))
    await expect(page.locator(`.overview-${id} > strong`)).toHaveText(
      String(count),
    );
  await page.screenshot({
    path: `${screenshots}/all-seven-desktop.png`,
    fullPage: true,
    animations: "disabled",
  });
  await page.clock.runFor(60000);
  await expect(page.locator(".overview-overdue > strong")).toHaveText("3");
  await page.clock.setSystemTime(new Date("2026-10-10T15:00:00Z"));
  await page.clock.runFor(30000);
  await expect(page.locator(".overview-today > strong")).toHaveText("1");
  await expect(page.locator(".overview-upcoming > strong")).toHaveText("3");
  await expect(page.locator(".overview-overdue > strong")).toHaveText("4");
  await saveChoice(page, DEFAULT_SUMMARY_CARDS);
});

test("all seven cards and their settings fit phones and failed saves keep the choice", async ({
  page,
}) => {
  await login(page);
  await saveChoice(page, SUMMARY_CARD_IDS);
  for (const width of [1440, 768, 390, 360]) {
    await page.setViewportSize({ width, height: 1000 });
    await noOverflow(page);
    const dialog = await choose(page, SUMMARY_CARD_IDS);
    await noOverflow(page);
    await expect(dialog.getByRole("checkbox")).toHaveCount(
      SUMMARY_CARD_IDS.length,
    );
    await expect(
      dialog.getByRole("checkbox", { name: "チームの進捗", exact: true }),
    ).toHaveCount(0);
    await expect(
      dialog.getByText("完了したタスクの保存期間は1年間です", { exact: false }),
    ).toHaveCount(2);
    if (width === 360)
      await page.screenshot({
        path: `${screenshots}/settings-mobile.png`,
        fullPage: true,
        animations: "disabled",
      });
    await dialog
      .getByRole("button", { name: "キャンセル", exact: true })
      .click();
  }
  await page.screenshot({
    path: `${screenshots}/all-seven-mobile.png`,
    fullPage: true,
    animations: "disabled",
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page
    .getByRole("button", { name: "設定とアカウント", exact: true })
    .click();
  await page.getByLabel("表示テーマ", { exact: true }).selectOption("dark");
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "閉じる", exact: true })
    .click();
  await page.screenshot({
    path: `${screenshots}/all-seven-dark.png`,
    fullPage: true,
    animations: "disabled",
  });
  await page.setViewportSize({ width: 360, height: 1000 });
  await noOverflow(page);
  await page.screenshot({
    path: `${screenshots}/all-seven-mobile-dark.png`,
    fullPage: true,
    animations: "disabled",
  });
  const dialog = await choose(page, []);
  await page.route("**/api/rpc/layout/save", (route) =>
    route.fulfill({
      status: 503,
      contentType: "application/json",
      body: '{"message":"Local test failure"}',
    }),
  );
  await dialog.getByRole("button", { name: "保存する", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "選択は保持されています",
  );
  await expect(dialog.getByRole("checkbox", { checked: true })).toHaveCount(0);
  await expect(page.locator(".overview-item")).toHaveCount(
    SUMMARY_CARD_IDS.length,
  );
  await page.unroute("**/api/rpc/layout/save");
  await dialog.getByRole("button", { name: "保存する", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator(".overview-item")).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".overview-empty")).toBeVisible();
  await saveChoice(page, ["overdue"]);
  await noOverflow(page);
  await saveChoice(page, DEFAULT_SUMMARY_CARDS);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page
    .getByRole("button", { name: "設定とアカウント", exact: true })
    .click();
  await page.getByLabel("表示テーマ", { exact: true }).selectOption("light");
  await expect(page.locator("html")).not.toHaveClass(/dark/);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "閉じる", exact: true })
    .click();
});
