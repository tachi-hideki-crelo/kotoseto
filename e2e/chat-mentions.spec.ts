import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { expect, type Page, test } from "@playwright/test";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import { closeChatComposer, openChatComposer } from "./chat-helper";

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
let projectName: string;
test.beforeEach(async ({ page }) => {
  projectName = `メンションの確認 ${crypto.randomUUID().slice(0, 8)}`;
  projectId = (
    await client().projects.create({
      workspaceId: "workspace-main",
      name: projectName,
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
  await openChatComposer(page);
}
const input = (page: Page) => page.getByLabel("メッセージ", { exact: true });

test("reopening channel and thread drafts preserves confirmed mentions and Escape closes the composer", async ({
  page,
}) => {
  await start(page);
  for (const thread of [false, true]) {
    if (thread) {
      await page
        .locator(".chat-main .chat-message")
        .first()
        .getByRole("button", { name: "スレッドで返信", exact: true })
        .click();
      await openChatComposer(page, true);
    }
    const area = page.locator(thread ? ".chat-thread-panel" : ".chat-main");
    let composer = area.getByRole("textbox");
    await composer.fill("@佐藤");
    await page.getByRole("option", { name: /佐藤 美咲/ }).click();
    await composer.press("Escape");
    await expect(area.locator(".chat-composer-sheet")).toHaveCount(0);
    composer = await openChatComposer(page, thread);
    await expect(composer).toHaveValue("@佐藤 美咲 ");
    await composer.press("ArrowLeft");
    await composer.press("ArrowRight");
    await expect(area.locator(".draft-mention")).toHaveText("@佐藤 美咲");
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await composer.press("Escape");
    await expect(area.locator(".chat-composer-sheet")).toHaveCount(0);
    composer = await openChatComposer(page, thread);
    await composer.pressSequentially("@舘");
    await expect(page.getByRole("listbox")).toBeVisible();
    await composer.press("Escape");
    await composer.press("Escape");
    await expect(area.locator(".chat-composer-sheet")).toHaveCount(0);
  }
});

test("one Backspace removes a confirmed mention in the channel and thread without altering nearby text or notifying deleted recipients", async ({
  page,
}) => {
  await start(page);
  await input(page).fill("@");
  await page.getByRole("option", { name: /佐藤 美咲/ }).click();
  await input(page).press("Backspace");
  await expect(input(page)).toHaveValue("");
  await expect(page.locator(".chat-main .draft-mention")).toHaveCount(0);
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await input(page).fill("前半 @佐藤");
  await page.getByRole("option", { name: /佐藤 美咲/ }).click();
  await input(page).pressSequentially("後半");
  await input(page).press("Meta+ArrowLeft");
  for (let offset = 0; offset < "前半 @佐藤 美咲 ".length; offset++)
    await input(page).press("ArrowRight");
  await input(page).press("Backspace");
  await expect(input(page)).toHaveValue("前半 後半");
  expect(
    await input(page).evaluate((element: HTMLTextAreaElement) => [
      element.selectionStart,
      element.selectionEnd,
    ]),
  ).toEqual([3, 3]);
  await input(page).press("Backspace");
  await expect(input(page)).toHaveValue("前半後半");
  // Typing the same name without choosing it again must not restore a recipient.
  await input(page).fill("メンション削除後の本文 @佐藤 美咲 確認");
  await input(page).press("Meta+Enter");
  await expect(input(page)).toHaveCount(0);
  const posted = (await client().threads.list({ projectId })).messages.find(
    (message) => message.body.startsWith("メンション削除後の本文"),
  );
  expect(posted?.mentions).toEqual([]);
  expect(
    (await client("demo-member").snapshot()).notifications.some(
      (notice) => notice.messageId === posted?.id,
    ),
  ).toBe(false);
  await page
    .locator(".chat-main .chat-message")
    .first()
    .getByRole("button", { name: "スレッドで返信", exact: true })
    .click();
  const reply = await openChatComposer(page, true);
  await reply.fill("@");
  await page.getByRole("option", { name: /佐藤 美咲/ }).click();
  await closeChatComposer(page);
  await openChatComposer(page, true);
  await reply.press("Backspace");
  await expect(reply).toHaveValue("");
  await expect(page.locator(".chat-thread-panel .draft-mention")).toHaveCount(
    0,
  );
});

test("virtual-keyboard input removes a mention as one token and composition deletion stays native", async ({
  page,
}) => {
  await start(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await input(page).fill("@");
  await page.getByRole("option", { name: /佐藤 美咲/ }).click();
  // Software keyboards may report only an InputEvent, without a Backspace keydown.
  await input(page).evaluate((element: HTMLTextAreaElement) => {
    const set = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set;
    set?.call(element, element.value.slice(0, -1));
    element.setSelectionRange(element.value.length, element.value.length);
    element.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        inputType: "deleteContentBackward",
      }),
    );
  });
  await expect(input(page)).toHaveValue("");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await input(page).fill("@");
  await page.getByRole("option", { name: /佐藤 美咲/ }).click();
  await input(page).dispatchEvent("compositionstart");
  await input(page).dispatchEvent("keydown", {
    key: "Backspace",
    isComposing: true,
    keyCode: 229,
  });
  await expect(input(page)).toHaveValue("@佐藤 美咲 ");
  await input(page).evaluate((element: HTMLTextAreaElement) => {
    const set = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value",
    )?.set;
    set?.call(element, element.value.slice(0, -1));
    element.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        inputType: "deleteContentBackward",
        isComposing: true,
      }),
    );
  });
  await expect(input(page)).toHaveValue("@佐藤 美咲");
  await input(page).dispatchEvent("compositionend");
  await input(page).press("Backspace");
  await expect(input(page)).toHaveValue("");
});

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
  await expect(input(page)).toHaveCount(0);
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
  await closeChatComposer(page);
  await page
    .getByRole("button", { name: "スレッドで返信", exact: true })
    .click();
  const reply = await openChatComposer(page, true);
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
  await page.locator(".chat-compose-destination").click();
  await expect(
    page.getByRole("listbox", { name: "メンションの候補" }),
  ).toHaveCount(0);
});

test("toolbar selection keeps the caret when replacing identical mention text and outside focus dismisses the picker", async ({
  page,
}) => {
  await start(page);
  await input(page).fill("@佐藤 美咲 ");
  await input(page).press("Meta+ArrowLeft");
  await expect
    .poll(() =>
      input(page).evaluate((element: HTMLTextAreaElement) => [
        element.selectionStart,
        element.selectionEnd,
      ]),
    )
    .toEqual([0, 0]);
  await input(page).press("Shift+Meta+ArrowRight");
  await expect
    .poll(() =>
      input(page).evaluate((element: HTMLTextAreaElement) => [
        element.selectionStart,
        element.selectionEnd,
      ]),
    )
    .toEqual([0, 7]);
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
  await page.locator(".chat-composer-sheet .dialog-header button").focus();
  await expect(
    page.getByRole("listbox", { name: "メンションの候補" }),
  ).toHaveCount(0);
  await closeChatComposer(page);
  await page
    .getByRole("button", { name: "チャットを検索", exact: true })
    .click();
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
  const reply = await openChatComposer(page, true);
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
  await input(page).press("Meta+ArrowLeft");
  await expect
    .poll(() =>
      input(page).evaluate((element: HTMLTextAreaElement) => [
        element.selectionStart,
        element.selectionEnd,
      ]),
    )
    .toEqual([0, 0]);
  for (let i = 0; i < 5; i++) await input(page).press("ArrowRight");
  await expect
    .poll(() =>
      input(page).evaluate((element: HTMLTextAreaElement) => [
        element.selectionStart,
        element.selectionEnd,
      ]),
    )
    .toEqual([5, 5]);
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
    "rgb(98, 173, 255)",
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

test("mouse selection survives a membership refresh between pressing and releasing the candidate", async ({
  page,
}) => {
  let includeEarlierMember = false;
  await page.route("**/api/rpc/snapshot", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    if (includeEarlierMember) {
      const member = data.json.people.find(
        (person: { id: string; projectId: string }) =>
          person.projectId === projectId && person.id === "demo-member",
      );
      data.json.people.unshift({
        ...member,
        id: "qa-new-candidate",
        name: "Alice",
        email: "alice@example.test",
      });
    }
    await route.fulfill({ response, json: data });
  });
  await start(page);
  await input(page).fill("@");
  const option = page.getByRole("option", { name: /佐藤 美咲/ });
  const box = await option.boundingBox();
  if (!box) throw new Error("Mention candidate is not visible");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  try {
    includeEarlierMember = true;
    await client("demo-member").messages.create({
      projectId,
      body: "候補の選択中に新しいメンバーを同期",
      operationId: crypto.randomUUID(),
    });
    await expect(
      page.locator(".chat-main .message-body").filter({
        hasText: "候補の選択中に新しいメンバーを同期",
      }),
    ).toBeVisible();
  } finally {
    await page.mouse.up();
  }
  await expect(input(page)).toHaveValue("@佐藤 美咲 ");
  await expect(page.locator(".chat-main .draft-mention")).toHaveText(
    "@佐藤 美咲",
  );
  await input(page).pressSequentially("宛先を維持して送信");
  await input(page).press("Meta+Enter");
  await expect(input(page)).toHaveCount(0);
  const posted = (await client().threads.list({ projectId })).messages.find(
    (message) => message.body.includes("宛先を維持して送信"),
  );
  expect(posted?.mentions).toEqual(["demo-member"]);
  expect(
    (await client("demo-member").snapshot()).notifications.some(
      (notice) => notice.kind === "mention" && notice.messageId === posted?.id,
    ),
  ).toBe(true);
});

test("selected mentions are blue before sending in both channel and thread drafts", async ({
  page,
}) => {
  await start(page);
  await input(page).fill("@");
  await page.getByRole("option", { name: /佐藤 美咲/ }).click();
  const mainHighlight = page.locator(".chat-main .chat-draft-highlight");
  await expect(mainHighlight).toHaveAttribute("aria-hidden", "true");
  await expect(mainHighlight.locator(".draft-mention")).toHaveCSS(
    "color",
    "rgb(7, 91, 200)",
  );
  await input(page).pressSequentially("確認お願いします\n次の行も入力できます");
  await expect(input(page)).toHaveValue(
    "@佐藤 美咲 確認お願いします\n次の行も入力できます",
  );
  await page.locator(".chat-main .composer").screenshot({
    path: "output/chat-input-recheck/2026-10-17/draft-mention-light.png",
  });
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await expect(mainHighlight.locator(".draft-mention")).toHaveCSS(
    "color",
    "rgb(98, 173, 255)",
  );
  await page.locator(".chat-main .composer").screenshot({
    path: "output/chat-input-recheck/2026-10-17/draft-mention-dark.png",
  });
  await closeChatComposer(page);
  await page
    .getByRole("button", { name: "スレッドで返信", exact: true })
    .click();
  const reply = await openChatComposer(page, true);
  await reply.fill("@");
  await page.getByRole("option", { name: /佐藤 美咲/ }).click();
  await expect(reply).toHaveValue("@佐藤 美咲 ");
  await expect(page.locator(".chat-thread-panel .draft-mention")).toHaveCSS(
    "color",
    "rgb(98, 173, 255)",
  );
  await page.setViewportSize({ width: 360, height: 844 });
  await expect(reply).toBeVisible();
  await expect(reply).toHaveCSS("font-size", "16px");
  await expect(
    page.locator(".chat-thread-panel .chat-draft-highlight"),
  ).toHaveCSS("font-size", "16px");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("draft highlighting follows textarea scrolling and preserves readable forced colors", async ({
  page,
}) => {
  await start(page);
  await input(page).fill("@");
  await page.getByRole("option", { name: /佐藤 美咲/ }).click();
  await input(page).pressSequentially(
    `<img src=x onerror=alert(1)>\n${"複数行の入力を確認します\n".repeat(25)}`,
  );
  const highlight = page.locator(".chat-main .chat-draft-highlight");
  await expect(highlight).toContainText("<img src=x onerror=alert(1)>");
  await expect(highlight.locator("img,script")).toHaveCount(0);
  await input(page).hover();
  await page.mouse.wheel(0, 1500);
  await expect
    .poll(() => input(page).evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  await expect
    .poll(() =>
      page.locator(".chat-main .chat-input-wrap").evaluate((element) => {
        const input = element.querySelector("textarea"),
          highlight = element.querySelector(".chat-draft-highlight");
        return Math.abs((input?.scrollTop ?? 0) - (highlight?.scrollTop ?? 0));
      }),
    )
    .toBe(0);
  expect(await highlight.evaluate((element) => element.clientWidth)).toBe(
    await input(page).evaluate((element) => element.clientWidth),
  );
  await page.emulateMedia({ forcedColors: "active" });
  await expect(highlight).toHaveCSS("display", "none");
  await expect(input(page)).not.toHaveCSS("color", "rgba(0, 0, 0, 0)");
  await expect(input(page)).toHaveValue(/複数行の入力を確認します/);
});

test("a removed same-named recipient is not highlighted as a remaining member", async ({
  page,
}) => {
  let sameName = false;
  let removed = false;
  await page.route("**/api/rpc/snapshot", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    data.json.people = data.json.people
      .filter(
        (person: { id: string; projectId: string }) =>
          !removed ||
          person.projectId !== projectId ||
          person.id !== "demo-member",
      )
      .map((person: { id: string; projectId: string; name: string }) =>
        person.projectId === projectId &&
        (person.id === "demo-owner" || sameName)
          ? { ...person, name: "Alex" }
          : person,
      );
    await route.fulfill({ response, json: data });
  });
  await start(page);
  await input(page).fill("@");
  await page.getByRole("option", { name: /Alex/ }).click();
  await expect(input(page)).toHaveValue("@Alex ");
  sameName = true;
  await client().messages.create({
    projectId,
    body: "同名のメンバーへの変更を同期",
    operationId: crypto.randomUUID(),
  });
  await expect(page.locator(".chat-main .message-body")).toContainText([
    "別のメンバーの投稿",
    "同名のメンバーへの変更を同期",
  ]);
  await input(page).pressSequentially("@");
  await expect(
    page.getByRole("option", { name: /Alex.*member@example.test/ }),
  ).toBeVisible();
  await page.getByRole("option", { name: /member@example.test/ }).click();
  await expect(input(page)).toHaveValue("@Alex @Alex <member@example.test> ");
  // Deleting the first mention retains both explicitly selected identities.
  await input(page).fill("@Alex <member@example.test> 退出後の宛先を確認");
  await expect(page.locator(".chat-main .draft-mention")).toHaveText(
    "@Alex <member@example.test>",
  );
  removed = true;
  await client().messages.create({
    projectId,
    body: "メンバーの退出を同期",
    operationId: crypto.randomUUID(),
  });
  await expect(
    page.locator(".chat-main .message-body").filter({
      hasText: "メンバーの退出を同期",
    }),
  ).toBeVisible();
  await expect(page.locator(".chat-main .draft-mention")).toHaveCount(0);
  await expect(page.locator(".chat-main .chat-draft-highlight")).toContainText(
    "@Alex <member@example.test> 退出後の宛先を確認",
  );
  await input(page).press("Meta+Enter");
  await expect(input(page)).toHaveCount(0);
  const posted = (await client().threads.list({ projectId })).messages.find(
    (message) => message.body.includes("退出後の宛先を確認"),
  );
  expect(posted?.mentions).toEqual([]);
});

test("a recipient selected during Chrome IME composition can be continued and sent", async ({
  page,
}) => {
  await start(page);
  await input(page).focus();
  const session = await page.context().newCDPSession(page);
  try {
    await session.send("Input.imeSetComposition", {
      text: "@佐藤",
      selectionStart: 3,
      selectionEnd: 3,
    });
    await page.getByRole("option", { name: /佐藤 美咲/ }).click();
    await expect(input(page)).toHaveValue("@佐藤 美咲 ");
    await expect(page.locator(".chat-main .draft-mention")).toHaveText(
      "@佐藤 美咲",
    );
    await input(page).pressSequentially("変換中に選択した宛先への確認");
    await input(page).press("Meta+Enter");
    await expect(input(page)).toHaveCount(0);
    const posted = (await client().threads.list({ projectId })).messages.find(
      (message) => message.body.includes("変換中に選択した宛先への確認"),
    );
    expect(posted?.mentions).toEqual(["demo-member"]);
  } finally {
    await session.detach();
  }
});

for (const platform of ["MacIntel", "Win32"]) {
  test(`home chat and thread confirm the selected recipient with Enter on ${platform}`, async ({
    page,
  }) => {
    await page.addInitScript(
      (platform) =>
        Object.defineProperty(navigator, "platform", { get: () => platform }),
      platform,
    );
    await page.goto("/?tab=chat");
    await page
      .getByRole("button", { name: new RegExp(`${projectName}のチャット`) })
      .click();
    await openChatComposer(page);
    await input(page).pressSequentially("@");
    const member = page.getByRole("option", { name: /佐藤 美咲/ });
    const count = await page.getByRole("option").count();
    for (let step = 0; step < count; step++) {
      await input(page).press("ArrowDown");
      if ((await member.getAttribute("aria-selected")) === "true") break;
    }
    await expect(member).toHaveAttribute("aria-selected", "true");
    await input(page).press("Enter");
    await expect(input(page)).toHaveValue("@佐藤 美咲 ");
    await expect(
      page.getByRole("listbox", { name: "メンションの候補" }),
    ).toHaveCount(0);
    await expect(page.locator(".chat-main .draft-mention")).toHaveText(
      "@佐藤 美咲",
    );
    await expect(page.locator(".chat-main .chat-message")).toHaveCount(1);
    await input(page).press("Enter");
    await input(page).pressSequentially("候補の確定後は改行できます");
    await input(page).press(
      platform === "MacIntel" ? "Meta+Enter" : "Control+Enter",
    );
    await expect(input(page)).toHaveCount(0);
    const posted = (await client().threads.list({ projectId })).messages.find(
      (message) => message.body.includes("候補の確定後は改行できます"),
    );
    expect(posted?.body).toBe("@佐藤 美咲 \n候補の確定後は改行できます");
    expect(posted?.mentions).toEqual(["demo-member"]);
    const own = page
      .locator(".chat-message-own")
      .filter({ hasText: "候補の確定後は改行できます" });
    await own
      .getByRole("button", { name: "スレッドで返信", exact: true })
      .click();
    const reply = await openChatComposer(page, true);
    await reply.pressSequentially("@佐藤");
    await reply.press("Enter");
    await expect(reply).toHaveValue("@佐藤 美咲 ");
    await reply.pressSequentially("返信の宛先も確定できます");
    await reply.press(platform === "MacIntel" ? "Meta+Enter" : "Control+Enter");
    await expect(reply).toHaveCount(0);
    const thread = await client().threads.get({
      projectId,
      messageId: posted?.id ?? "",
    });
    expect(thread.messages.at(-1)?.mentions).toEqual(["demo-member"]);
  });
}

test("mouse fallback confirms before release even if pointer events do not reach the picker", async ({
  page,
}) => {
  await page.addInitScript(() =>
    document.addEventListener(
      "pointerdown",
      (event) => {
        if (
          event.target instanceof Element &&
          event.target.closest(".chat-mention-suggestions")
        )
          event.stopImmediatePropagation();
      },
      true,
    ),
  );
  let includeEarlierMember = false;
  await page.route("**/api/rpc/snapshot", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    if (includeEarlierMember) {
      const member = data.json.people.find(
        (person: { id: string; projectId: string }) =>
          person.projectId === projectId && person.id === "demo-member",
      );
      data.json.people.unshift({
        ...member,
        id: "qa-mouse-earlier-member",
        name: "Alice",
        email: "alice@example.test",
      });
    }
    await route.fulfill({ response, json: data });
  });
  await start(page);
  await input(page).pressSequentially("@");
  const box = await page
    .getByRole("option", { name: /佐藤 美咲/ })
    .boundingBox();
  if (!box) throw new Error("Mention candidate is not visible");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  try {
    includeEarlierMember = true;
    await client("demo-member").messages.create({
      projectId,
      body: "マウス操作中の候補の更新",
      operationId: crypto.randomUUID(),
    });
    await expect(
      page
        .locator(".chat-main .message-body")
        .filter({ hasText: "マウス操作中の候補の更新" }),
    ).toBeVisible();
  } finally {
    await page.mouse.up();
  }
  await expect(input(page)).toHaveValue("@佐藤 美咲 ");
});
