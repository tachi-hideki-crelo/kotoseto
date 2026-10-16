import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { expect, type Page, test } from "@playwright/test";
import type { AppRouterClient } from "../packages/api/src/routers/index";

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
test.beforeEach(async ({ page }) => {
  projectId = (
    await client().projects.create({
      workspaceId: "workspace-main",
      name: "メンションの確認",
      color: "#725bd4",
      operationId: crypto.randomUUID(),
    })
  ).id;
  const invite = await client().invitations.create({
    projectId,
    email: "member@example.test",
    operationId: crypto.randomUUID(),
  });
  await client("demo-member").invitations.accept({
    token: new URL(invite.url).hash.slice(8),
    operationId: crypto.randomUUID(),
  });
  await client("demo-member").messages.create({
    projectId,
    body: "別のメンバーの投稿",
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
});
test.afterEach(async ({ page }) => {
  await page.unrouteAll({ behavior: "wait" });
});
async function start(page: Page, platform = "MacIntel") {
  await page.addInitScript(
    (platform) =>
      Object.defineProperty(navigator, "platform", { get: () => platform }),
    platform,
  );
  await page.goto(`/?project=${projectId}&tab=chat`);
  await expect(page.locator(".chat-main .chat-message")).toHaveCount(1);
}
const input = (page: Page) => page.getByLabel("メッセージ", { exact: true });

test("mention candidates remain selectable when focus moves from the input into the picker", async ({
  page,
}) => {
  await start(page);
  await input(page).fill("@佐藤");
  const option = page.getByRole("option", { name: /佐藤 美咲/ });
  await option.focus();
  await expect(option).toBeFocused();
  await option.press("Enter");
  await expect(input(page)).toHaveValue("@佐藤 美咲 ");
  await expect(input(page)).toBeFocused();
  await input(page).pressSequentially("フォーカス移動後のメンション");
  await input(page).press("Meta+Enter");
  const posted = (await client().threads.list({ projectId })).messages.find(
    (m) => m.body.includes("フォーカス移動後のメンション"),
  );
  expect(posted?.mentions).toEqual(["demo-member"]);
  expect(
    (await client("demo-member").snapshot()).notifications.some(
      (n) => n.kind === "mention" && n.messageId === posted?.id,
    ),
  ).toBe(true);
  await page.screenshot({
    path: "output/mention-selection-fix/2026-10-17/desktop-blue-mention.png",
    fullPage: true,
  });
  await page.locator(".chat-main").screenshot({
    path: "output/mention-selection-fix/2026-10-17/chat-blue-mention.png",
  });
});

test("a focused member keeps their identity when an earlier candidate disappears during a membership refresh", async ({
  page,
}) => {
  let includeFirst = true;
  await page.route("**/api/rpc/snapshot", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    const bob = data.json.people.find(
      (p: { id: string; projectId: string }) =>
        p.projectId === projectId && p.id === "demo-member",
    );
    const carol = data.json.people.find(
      (p: { id: string; projectId: string }) =>
        p.projectId === projectId && p.id === "demo-owner",
    );
    data.json.people = [
      ...data.json.people.filter(
        (p: { projectId: string }) => p.projectId !== projectId,
      ),
      ...(includeFirst
        ? [
            {
              ...bob,
              id: "qa-earlier-member",
              name: "Alice",
              email: "alice@example.test",
            },
          ]
        : []),
      { ...bob, name: "Bob" },
      { ...carol, name: "Carol" },
    ];
    await route.fulfill({ response, json: data });
  });
  await start(page);
  await input(page).fill("@");
  const bob = page.getByRole("option", { name: /Bob/ });
  await bob.focus();
  await expect(bob).toHaveAttribute("aria-selected", "true");
  includeFirst = false;
  await client().messages.create({
    projectId,
    body: "候補を更新するための投稿",
    operationId: crypto.randomUUID(),
  });
  await expect(page.getByRole("option", { name: /Alice/ })).toHaveCount(0);
  await expect(bob).toBeFocused();
  await expect(bob).toHaveAttribute("aria-selected", "true");
  await bob.press("ArrowDown");
  const carol = page.getByRole("option", { name: /Carol/ });
  await expect(carol).toBeFocused();
  await carol.press("ArrowUp");
  await expect(bob).toBeFocused();
  await bob.press("Tab");
  await expect(input(page)).toHaveValue("@Bob ");
  await input(page).pressSequentially("選択した相手への確認");
  await input(page).press("Meta+Enter");
  await expect(input(page)).toHaveValue("");
  const posted = (await client().threads.list({ projectId })).messages.find(
    (m) => m.body.includes("選択した相手への確認"),
  );
  expect(posted?.mentions).toEqual(["demo-member"]);
  expect(
    (await client("demo-member").snapshot()).notifications.some(
      (n) => n.kind === "mention" && n.messageId === posted?.id,
    ),
  ).toBe(true);
});

test("focused candidates support arrow navigation and Escape in both the channel and thread composer", async ({
  page,
}) => {
  await start(page);
  await input(page).fill("@");
  await input(page).press("Shift+Tab");
  const options = page
    .getByRole("listbox", { name: "メンションの候補" })
    .getByRole("option");
  await expect(options.last()).toBeFocused();
  await options.last().press("ArrowUp");
  await expect(options.first()).toBeFocused();
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await options.first().press("ArrowDown");
  await expect(options.last()).toBeFocused();
  await options.last().press("Escape");
  await expect(
    page.getByRole("listbox", { name: "メンションの候補" }),
  ).toHaveCount(0);
  await expect(input(page)).toBeFocused();
  await expect(input(page)).toHaveValue("@");
  await page
    .getByRole("button", { name: "スレッドで返信", exact: true })
    .click();
  const reply = page.getByLabel("スレッドへの返信", { exact: true });
  await reply.fill("@");
  await reply.press("Shift+Tab");
  await expect(options.last()).toBeFocused();
  await options.last().press("Escape");
  await expect(
    page.getByRole("listbox", { name: "メンションの候補" }),
  ).toHaveCount(0);
  await expect(reply).toBeFocused();
  await expect(reply).toHaveValue("@");
});

test("a browser blur without a related target preserves selection until the candidate is activated or an outside pointer dismisses it", async ({
  page,
}) => {
  await start(page);
  await input(page).fill("@佐藤");
  await input(page).evaluate((element: HTMLTextAreaElement) => element.blur());
  const option = page.getByRole("option", { name: /佐藤 美咲/ });
  await expect(option).toBeVisible();
  await option.click();
  await expect(input(page)).toHaveValue("@佐藤 美咲 ");
  await input(page).fill("@");
  await expect(
    page.getByRole("listbox", { name: "メンションの候補" }),
  ).toBeVisible();
  await page.locator(".chat-messages").click({ position: { x: 4, y: 4 } });
  await expect(
    page.getByRole("listbox", { name: "メンションの候補" }),
  ).toHaveCount(0);
});

test("toolbar selection keeps the caret when replacing identical mention text and outside focus dismisses the picker", async ({
  page,
}) => {
  await start(page);
  await input(page).fill("@佐藤 美咲 ");
  await input(page).press("Home");
  await input(page).press("Shift+End");
  await page
    .getByRole("button", { name: "メンションするメンバーを選択" })
    .click();
  await page.getByRole("option", { name: /佐藤 美咲/ }).click();
  await expect(input(page)).toHaveValue("@佐藤 美咲 ");
  await expect(input(page)).toBeFocused();
  expect(
    await input(page).evaluate((element: HTMLTextAreaElement) => [
      element.selectionStart,
      element.selectionEnd,
    ]),
  ).toEqual([7, 7]);
  await input(page).pressSequentially("後続の文章");
  await expect(input(page)).toHaveValue("@佐藤 美咲 後続の文章");
  await input(page).fill("@");
  await expect(
    page.getByRole("listbox", { name: "メンションの候補" }),
  ).toBeVisible();
  await page.getByPlaceholder("チャットの本文を検索（2文字以上）").focus();
  await expect(
    page.getByRole("listbox", { name: "メンションの候補" }),
  ).toHaveCount(0);
});

test("reselecting a member after a name overlap keeps the original mention when the later one is deleted", async ({
  page,
}) => {
  let overlapping = false;
  await page.route("**/api/rpc/snapshot", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    for (const person of data.json.people)
      if (person.projectId === projectId)
        person.name =
          person.id === "demo-member"
            ? "Alex"
            : overlapping
              ? "Alex Smith"
              : "Other";
    await route.fulfill({ response, json: data });
  });
  await start(page);
  await input(page).fill("@Alex");
  await input(page).press("Tab");
  await expect(input(page)).toHaveValue("@Alex ");
  overlapping = true;
  await client().messages.create({
    projectId,
    body: "メンバー情報を更新した後の投稿",
    operationId: crypto.randomUUID(),
  });
  await expect(
    page.locator(".chat-main .chat-message-own .message-meta strong"),
  ).toHaveText("Alex Smith");
  await input(page).press("End");
  await input(page).press("Enter");
  await input(page).pressSequentially("@Alex");
  await page.getByRole("option", { name: /member@example\.test/ }).click();
  await expect(input(page)).toHaveValue("@Alex \n@Alex <member@example.test> ");
  await input(page).fill("@Alex \n残した最初のメンションです");
  await input(page).press("Meta+Enter");
  const row = page
    .locator(".chat-message-own")
    .filter({ hasText: "残した最初のメンションです" });
  await expect(row.locator(".message-mention")).toHaveText("@Alex");
  const message = (await client().threads.list({ projectId })).messages.find(
    (m) => m.body.includes("残した最初のメンションです"),
  );
  expect(message?.mentions).toEqual(["demo-member"]);
});

test("keyboard navigation keeps a candidate in a long member list visible", async ({
  page,
}) => {
  await page.route("**/api/rpc/snapshot", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    const person = data.json.people.find(
      (p: { projectId: string }) => p.projectId === projectId,
    );
    data.json.people.push(
      ...Array.from({ length: 14 }, (_, i) => ({
        ...person,
        id: `qa-${i}`,
        name: `候補 ${i}`,
        email: `person${i}@example.test`,
      })),
    );
    await route.fulfill({ response, json: data });
  });
  await start(page);
  await input(page).fill("@候補");
  await expect(page.getByRole("option")).toHaveCount(14);
  await input(page).press("ArrowUp");
  const option = page.getByRole("option", { name: /候補 13/ });
  await expect(option).toHaveAttribute("aria-selected", "true");
  expect(
    await option.evaluate((el) => {
      const box = el.getBoundingClientRect(),
        menu = el.parentElement?.getBoundingClientRect();
      return Boolean(menu && box.top >= menu.top && box.bottom <= menu.bottom);
    }),
  ).toBe(true);
  await input(page).press("Tab");
  await expect(input(page)).toHaveValue("@候補 13 ");
});

test("typing text after selecting a recipient keeps the picker closed until another @", async ({
  page,
}) => {
  await start(page);
  await input(page).fill("@佐藤");
  await input(page).press("Tab");
  await input(page).pressSequentially("確認をお願いします");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await input(page).pressSequentially(" @立");
  await expect(page.getByRole("option", { name: /立 秀樹/ })).toBeVisible();
});

test("typing @ filters members, selects at cursor, highlights posted mentions and notifies recipient", async ({
  page,
}) => {
  await start(page);
  await input(page).fill("@佐藤");
  const menu = page.getByRole("listbox", { name: "メンションの候補" });
  await expect(menu.getByRole("option")).toHaveCount(1);
  await menu.getByRole("option", { name: /佐藤 美咲/ }).click();
  await expect(input(page)).toHaveValue("@佐藤 美咲 ");
  await expect(menu).toHaveCount(0);
  await input(page).press("End");
  await input(page).press("Enter");
  await input(page).pressSequentially("確認をお願いします");
  await expect(page.locator(".chat-main .chat-message")).toHaveCount(1);
  await expect(input(page)).toHaveValue("@佐藤 美咲 \n確認をお願いします");
  await input(page).press("Meta+Enter");
  const row = page
    .locator(".chat-message-own")
    .filter({ hasText: "確認をお願いします" });
  await expect(row.locator(".message-mention")).toHaveText("@佐藤 美咲");
  expect(
    await row.evaluate((el) => getComputedStyle(el).backgroundColor),
  ).not.toBe(
    await page
      .locator(".chat-message-other")
      .evaluate((el) => getComputedStyle(el).backgroundColor),
  );
  expect(
    await row
      .locator(".message-mention")
      .evaluate((el) => getComputedStyle(el).color),
  ).not.toBe(
    await row
      .locator(".message-body")
      .evaluate((el) => getComputedStyle(el).color),
  );
  const posted = (await client().threads.list({ projectId })).messages.find(
    (m) => m.body.includes("確認をお願いします"),
  );
  expect(posted?.mentions).toEqual(["demo-member"]);
  expect(
    (await client("demo-member").snapshot()).notifications.some(
      (n) => n.kind === "mention" && n.messageId === posted?.id,
    ),
  ).toBe(true);
});

test("Windows uses Ctrl+Enter and plain Enter remains a newline in both composers", async ({
  page,
}) => {
  await start(page, "Win32");
  await expect(page.locator(".composer-hint")).toHaveText(
    "Ctrl + Enterで送信 · Enterで改行",
  );
  await input(page).fill("Windows一行目");
  await input(page).press("Enter");
  await input(page).pressSequentially("二行目");
  await expect(input(page)).toHaveValue("Windows一行目\n二行目");
  await expect(page.locator(".chat-main .chat-message")).toHaveCount(1);
  await input(page).press("Control+Enter");
  const row = page
    .locator(".chat-message-own")
    .filter({ hasText: "Windows一行目" });
  await expect(row).toBeVisible();
  await row
    .getByRole("button", { name: "スレッドで返信", exact: true })
    .click();
  const reply = page.getByLabel("スレッドへの返信", { exact: true });
  await reply.fill("@佐藤");
  await reply.press("Tab");
  await expect(reply).toHaveValue("@佐藤 美咲 ");
  await reply.press("Enter");
  await reply.pressSequentially("返信の内容");
  await reply.press("Control+Enter");
  await expect(page.locator(".chat-thread-panel .message-mention")).toHaveText(
    "@佐藤 美咲",
  );
});

test("cursor insertion preserves suffix, IME Enter never sends and Escape dismisses suggestions", async ({
  page,
}) => {
  await start(page);
  await input(page).fill("前半 @佐 後半");
  await input(page).press("Home");
  for (let i = 0; i < 5; i++) await input(page).press("ArrowRight");
  await page.getByRole("option", { name: /佐藤 美咲/ }).click();
  await expect(input(page)).toHaveValue("前半 @佐藤 美咲  後半");
  await input(page).dispatchEvent("compositionstart");
  await input(page).dispatchEvent("keydown", {
    key: "Enter",
    metaKey: true,
    isComposing: true,
    keyCode: 229,
  });
  await input(page).dispatchEvent("compositionend");
  await expect(page.locator(".chat-main .chat-message")).toHaveCount(1);
  await input(page).fill("@");
  await expect(page.getByRole("listbox")).toBeVisible();
  await input(page).press("Escape");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await input(page).fill("member@example.test");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await page
    .getByRole("button", { name: "メンションするメンバーを選択" })
    .click();
  await expect(page.getByRole("listbox").getByRole("option")).toHaveCount(2);
});

test("touch mention selection works in narrow light and dark themes", async ({
  browser,
}) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const page = await context.newPage();
  await context.addCookies([
    {
      name: "taskroom_dev",
      value: "demo-owner",
      url: test.info().project.use.baseURL ?? "http://127.0.0.1:8788",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await start(page);
  await input(page).fill("@佐藤");
  await page.getByRole("option", { name: /佐藤 美咲/ }).tap();
  await expect(input(page)).toHaveValue("@佐藤 美咲 ");
  await page.getByRole("button", { name: "送信", exact: true }).tap();
  await expect(page.locator(".message-mention")).toHaveText("@佐藤 美咲");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await expect(page.locator(".message-mention")).toHaveCSS(
    "color",
    "rgb(7, 91, 200)",
  );
  await expect(page.locator(".message-mention")).toHaveCSS(
    "background-color",
    "rgb(227, 239, 255)",
  );
  await page.screenshot({
    path: "output/mention-selection-fix/2026-10-17/mobile-light.png",
    fullPage: true,
  });
  await page.evaluate(() => {
    document.documentElement.classList.add("dark");
  });
  await expect(page.locator(".message-mention")).toHaveCSS(
    "color",
    "rgb(139, 195, 255)",
  );
  await expect(page.locator(".message-mention")).toHaveCSS(
    "background-color",
    "rgb(28, 54, 87)",
  );
  await page.screenshot({
    path: "output/mention-selection-fix/2026-10-17/mobile-dark.png",
    fullPage: true,
  });
  await context.close();
});
