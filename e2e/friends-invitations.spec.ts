import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { expect, type Page, test } from "@playwright/test";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import { openSettings } from "./settings-helper";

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
const projects: string[] = [],
  friends: { id: string; user: string }[] = [];
async function project() {
  const result = await client().projects.create({
    workspaceId: "workspace-main",
    name: `ともだち招待 ${crypto.randomUUID().slice(0, 6)}`,
    color: "#6686b0",
    operationId: crypto.randomUUID(),
  });
  projects.push(result.id);
  return result.id;
}
async function login(page: Page, user = "demo-owner", url = "/") {
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: user,
      url: test.info().project.use.baseURL ?? "http://127.0.0.1:8788",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.goto(url);
  await expect(page.locator(".content-tabs")).toBeVisible();
}
async function openFriends(page: Page) {
  const settings = await openSettings(page);
  await settings
    .getByRole("button", { name: "ともだちリスト", exact: true })
    .click();
  return page.getByRole("dialog", { name: "ともだちリスト", exact: true });
}
test.afterAll(async () => {
  for (const friend of friends)
    await client(friend.user)
      .friends.remove({ id: friend.id, operationId: crypto.randomUUID() })
      .catch(() => undefined);
  for (const id of projects)
    await client().projects.delete({ id, operationId: crypto.randomUUID() });
});

test("team member addition is personal and the saved contact can be selected for invitation", async ({
  page,
}) => {
  await login(page, "demo-owner", "/?project=project-web");
  await page
    .getByRole("button", { name: "プロジェクトの設定", exact: true })
    .click();
  const settings = page.getByRole("dialog", {
    name: "プロジェクトの設定",
    exact: true,
  });
  await settings
    .getByRole("button", {
      name: "佐藤 美咲をともだちリストに追加",
      exact: true,
    })
    .click();
  await expect(settings.getByText("追加済み", { exact: true })).toBeVisible();
  const saved = (await client().friends.list({})).friends.find(
    (f) => f.userId === "demo-member",
  );
  expect(saved).toBeDefined();
  friends.push({ id: saved?.id ?? "", user: "demo-owner" });
  await settings.getByRole("button", { name: "閉じる", exact: true }).click();
  const id = await project();
  await page.goto(`/?project=${id}`);
  await page
    .getByRole("button", { name: "プロジェクトの設定", exact: true })
    .click();
  await settings
    .getByLabel("ともだちリストから選ぶ", { exact: true })
    .selectOption(saved?.id ?? "");
  await expect(
    settings.getByLabel("招待するメールアドレス", { exact: true }),
  ).toHaveCount(0);
  await settings
    .getByRole("button", { name: "招待メールを送信", exact: true })
    .click();
  await expect(settings.getByRole("status")).toContainText(
    "メールは送信していません",
  );
  await expect(
    page.getByRole("dialog", { name: "ともだちリストに追加", exact: true }),
  ).toHaveCount(0);
  await settings.getByRole("button", { name: "閉じる", exact: true }).click();
  const list = await openFriends(page);
  await expect(
    list.getByText("佐藤 美咲", { exact: true }).first(),
  ).toBeVisible();
  await page.screenshot({
    path: "output/friends-invitations/2026-10-15/pc-friends.png",
    animations: "disabled",
  });
  await list.getByRole("button", { name: "設定に戻る", exact: true }).click();
  await expect(
    page.getByRole("dialog", { name: "設定", exact: true }),
  ).toBeVisible();
});
test("new invitations ask for explicit friend addition and cancellation leaves the list unchanged", async ({
  page,
}) => {
  const id = await project(),
    email = `invited-${crypto.randomUUID()}@example.test`;
  await login(page, "demo-owner", `/?project=${id}`);
  await page
    .getByRole("button", { name: "プロジェクトの設定", exact: true })
    .click();
  const settings = page.getByRole("dialog", {
    name: "プロジェクトの設定",
    exact: true,
  });
  await settings
    .getByLabel("招待するメールアドレス", { exact: true })
    .fill(email);
  await settings
    .getByRole("button", { name: "招待メールを送信", exact: true })
    .click();
  const prompt = page.getByRole("dialog", {
    name: "ともだちリストに追加",
    exact: true,
  });
  await expect(
    prompt.getByText("このアカウントをともだちリストに追加しますか？", {
      exact: true,
    }),
  ).toBeVisible();
  await expect(prompt.getByText(email, { exact: true }).first()).toBeVisible();
  await prompt
    .getByRole("button", { name: "今回は追加しない", exact: true })
    .click();
  expect(
    (await client().friends.list({})).friends.some(
      (friend) => friend.email === email,
    ),
  ).toBe(false);
  const link = await settings
    .getByLabel("招待リンク", { exact: true })
    .inputValue();
  expect(link).toContain("/#invite=");
  // A deliberate new invitation must not replay the previous operation.
  await settings
    .getByRole("button", { name: "招待メールを送信", exact: true })
    .click();
  await expect(prompt).toBeVisible();
  await prompt
    .getByRole("button", { name: "今回は追加しない", exact: true })
    .click();
  await expect(
    settings.getByLabel("招待リンク", { exact: true }),
  ).not.toHaveValue(link);
  await settings.getByRole("button", { name: "閉じる", exact: true }).click();
  const list = await openFriends(page);
  const row = list.locator(".member-row").filter({ hasText: email });
  await row
    .getByRole("button", { name: "ともだちリストに追加", exact: true })
    .click();
  await expect(
    row.getByRole("button", { name: "追加済み", exact: true }),
  ).toBeDisabled();
  const added = (await client().friends.list({})).friends.find(
    (friend) => friend.email === email,
  );
  expect(added).toBeDefined();
  friends.push({ id: added?.id ?? "", user: "demo-owner" });
});
test("friends changed on another device refresh while the list remains open", async ({
  page,
}) => {
  const id = await project(),
    email = `synced-${crypto.randomUUID()}@example.test`;
  const invitation = await client().invitations.create({
    projectId: id,
    email,
    operationId: crypto.randomUUID(),
  });
  await login(page);
  const list = await openFriends(page);
  const savedSection = list.locator(".friend-section").filter({
    has: page.getByRole("heading", { name: "保存したともだち", exact: true }),
  });
  await expect(savedSection.getByText(email, { exact: true })).toHaveCount(0);
  await client().friends.add({
    invitationId: invitation.id,
    operationId: crypto.randomUUID(),
  });
  const added = (await client().friends.list({})).friends.find(
    (friend) => friend.email === email,
  );
  if (!added) throw new Error("Expected newly saved friend");
  friends.push({ id: added.id, user: "demo-owner" });
  await expect(
    savedSection.getByText(email, { exact: true }).first(),
  ).toBeVisible();
  await client().friends.remove({
    id: added.id,
    operationId: crypto.randomUUID(),
  });
  await expect(savedSection.getByText(email, { exact: true })).toHaveCount(0);
});
test("an open invitation picker refreshes additions and clears a removed selection", async ({
  page,
}) => {
  const id = await project(),
    email = `picker-${crypto.randomUUID()}@example.test`;
  const invite = await client().invitations.create({
    projectId: id,
    email,
    operationId: crypto.randomUUID(),
  });
  await login(page, "demo-owner", `/?project=${id}`);
  await page
    .getByRole("button", { name: "プロジェクトの設定", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "プロジェクトの設定",
    exact: true,
  });
  await client().friends.add({
    invitationId: invite.id,
    operationId: crypto.randomUUID(),
  });
  const added = (await client().friends.list({})).friends.find(
    (friend) => friend.email === email,
  );
  if (!added) throw new Error("Expected saved friend");
  friends.push({ id: added.id, user: "demo-owner" });
  const picker = dialog.getByLabel("ともだちリストから選ぶ", { exact: true });
  await expect(
    picker.getByRole("option", { name: `${email}（${email}）`, exact: true }),
  ).toHaveCount(1);
  await picker.selectOption(added.id);
  await expect(
    dialog.getByLabel("招待するメールアドレス", { exact: true }),
  ).toHaveCount(0);
  await client().friends.remove({
    id: added.id,
    operationId: crypto.randomUUID(),
  });
  await expect(picker).toHaveValue("");
  await expect(
    dialog.getByLabel("招待するメールアドレス", { exact: true }),
  ).toBeVisible();
});
test("a contact can be re-added after another device removes it without reopening the dialog", async ({
  page,
}) => {
  const email = `readd-${crypto.randomUUID()}@example.test`,
    invite = await client().invitations.create({
      projectId: await project(),
      email,
      operationId: crypto.randomUUID(),
    });
  await login(page);
  const list = await openFriends(page);
  const section = list.locator(".friend-section").filter({
    has: page.getByRole("heading", {
      name: "招待した・招待を受けたアカウント",
      exact: true,
    }),
  });
  const row = section.locator(".member-row").filter({ hasText: email });
  await row
    .getByRole("button", { name: "ともだちリストに追加", exact: true })
    .click();
  await expect(
    row.getByRole("button", { name: "追加済み", exact: true }),
  ).toBeVisible();
  const first = (await client().friends.list({})).friends.find(
    (friend) => friend.email === email,
  );
  if (!first) throw new Error("Expected initial friend");
  await client().friends.remove({
    id: first.id,
    operationId: crypto.randomUUID(),
  });
  await row
    .getByRole("button", { name: "ともだちリストに追加", exact: true })
    .click();
  const saved = list.locator(".friend-section").filter({
    has: page.getByRole("heading", { name: "保存したともだち", exact: true }),
  });
  await expect(saved.getByText(email, { exact: true }).first()).toBeVisible();
  const second = (await client().friends.list({})).friends.find(
    (friend) => friend.email === email,
  );
  expect(second?.id).not.toBe(first.id);
  if (!second) throw new Error("Expected re-added friend");
  friends.push({ id: second.id, user: "demo-owner" });
  expect(invite.id).toBeTruthy();
});
test("member-row addition reconciles a remote removal and allows another add", async ({
  page,
}) => {
  const id = await project();
  const invite = await client().invitations.create({
    projectId: id,
    email: "outsider@example.test",
    operationId: crypto.randomUUID(),
  });
  await client("demo-outsider").invitations.acceptReceived({
    id: invite.id,
    operationId: crypto.randomUUID(),
  });
  const prior = (await client().friends.list({})).friends.find(
    (friend) => friend.userId === "demo-outsider",
  );
  if (prior)
    await client().friends.remove({
      id: prior.id,
      operationId: crypto.randomUUID(),
    });
  const name = (await client().snapshot()).people.find(
    (person) => person.id === "demo-outsider" && person.projectId === id,
  )?.name;
  if (!name) throw new Error("Expected invited member");
  await login(page, "demo-owner", `/?project=${id}`);
  await page
    .getByRole("button", { name: "プロジェクトの設定", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "プロジェクトの設定",
    exact: true,
  });
  const button = dialog.getByRole("button", {
    name: `${name}をともだちリストに追加`,
    exact: true,
  });
  await button.click();
  await expect(button).toBeDisabled();
  await expect(button).toHaveText("追加済み");
  const first = (await client().friends.list({})).friends.find(
    (friend) => friend.userId === "demo-outsider",
  );
  if (!first) throw new Error("Expected saved member");
  await client().friends.remove({
    id: first.id,
    operationId: crypto.randomUUID(),
  });
  await expect(button).toBeEnabled();
  await button.click();
  await expect(button).toBeDisabled();
  await expect(button).toHaveText("追加済み");
  const second = (await client().friends.list({})).friends.find(
    (friend) => friend.userId === "demo-outsider",
  );
  if (!second) throw new Error("Expected re-added member");
  expect(second.id).not.toBe(first.id);
  friends.push({ id: second.id, user: "demo-owner" });
});
test("saved member and invitation buttons stay correct beyond the loaded friend page", async ({
  page,
}) => {
  const peer = (await client().snapshot()).people.find(
    (person) => person.id === "demo-member",
  );
  if (!peer) throw new Error("Expected shared project member");
  let saved = true;
  await page.route("**/api/rpc/snapshot", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({
      response,
      json: {
        ...body,
        json: { ...body.json, friendUserIds: saved ? [peer.id] : [] },
      },
    });
  });
  await page.route("**/api/rpc/friends/list", (route) =>
    route.fulfill({
      json: {
        json: {
          friends: Array.from({ length: 50 }, (_, index) => ({
            id: `page-${index}`,
            email: `page-${index}@example.test`,
            name: `Page ${index}`,
            image: null,
            userId: null,
            createdAt: "2030-01-01T00:00:00.000Z",
          })),
          nextCursor: { id: "page-49", createdAt: "2030-01-01T00:00:00.000Z" },
        },
      },
    }),
  );
  await page.route("**/api/rpc/friends/candidates", (route) =>
    route.fulfill({
      json: {
        json: {
          candidates: [
            {
              source: { invitationId: "older-invitation" },
              email: "older-saved@example.test",
              name: "Older saved contact",
              image: null,
              isFriend: saved,
            },
          ],
          nextCursor: null,
        },
      },
    }),
  );
  await login(page);
  const dialog = await openFriends(page);
  const team = dialog.locator(".friend-section").filter({
    has: page.getByRole("heading", { name: "チームのメンバー", exact: true }),
  });
  const memberRow = team.locator(".member-row").filter({ hasText: peer.email });
  const historyRow = dialog
    .locator(".member-row")
    .filter({ hasText: "older-saved@example.test" });
  await expect(
    memberRow.getByRole("button", { name: "追加済み", exact: true }),
  ).toBeDisabled();
  await expect(
    historyRow.getByRole("button", { name: "追加済み", exact: true }),
  ).toBeDisabled();
  saved = false;
  // A separate device mutation triggers the normal account synchronization.
  const invitation = await client().invitations.create({
    projectId: "project-web",
    email: `revision-${crypto.randomUUID()}@example.test`,
    operationId: crypto.randomUUID(),
  });
  await client().friends.add({
    invitationId: invitation.id,
    operationId: crypto.randomUUID(),
  });
  const added = (await client().friends.list({})).friends.find(
    (friend) => friend.email === invitation.friendCandidate.email,
  );
  if (added) friends.push({ id: added.id, user: "demo-owner" });
  await expect(
    memberRow.getByRole("button", {
      name: "ともだちリストに追加",
      exact: true,
    }),
  ).toBeEnabled();
  await expect(
    historyRow.getByRole("button", {
      name: "ともだちリストに追加",
      exact: true,
    }),
  ).toBeEnabled();
  await page.unrouteAll({ behavior: "wait" });
});
for (const failSnapshot of [false, true]) {
  test(`local friend removal refreshes saved member flags without sync messages${failSnapshot ? " and recovers a failed snapshot without deleting again" : ""}`, async ({
    page,
  }) => {
    await client().friends.add({
      projectId: "project-web",
      userId: "demo-member",
      operationId: crypto.randomUUID(),
    });
    const initial = await client().snapshot();
    const peer = initial.people.find((person) => person.id === "demo-member");
    if (!peer) throw new Error("Expected saved shared member");
    let snapshotReads = 0,
      failNext = false,
      removals = 0;
    await page.routeWebSocket(/\/api\/sync(?:\?|$)/, (socket) => {
      socket.onMessage((message) => {
        if (message === "ping") socket.send("pong");
      });
    });
    await page.route("**/api/rpc/snapshot", async (route) => {
      snapshotReads++;
      if (failNext) {
        failNext = false;
        return route.fulfill({
          status: 503,
          json: {
            json: {
              defined: false,
              code: "SERVICE_UNAVAILABLE",
              status: 503,
              message: "Temporary snapshot outage",
            },
          },
        });
      }
      return route.continue();
    });
    await page.route("**/api/rpc/friends/remove", (route) => {
      removals++;
      return route.continue();
    });
    await login(page);
    await expect.poll(() => snapshotReads).toBeGreaterThan(1);
    const dialog = await openFriends(page);
    const member = dialog
      .locator(".friend-section")
      .filter({
        has: page.getByRole("heading", {
          name: "チームのメンバー",
          exact: true,
        }),
      })
      .locator(".member-row")
      .filter({ hasText: peer.email });
    const remove = dialog.getByRole("button", {
      name: `${peer.name}をともだちリストから外す`,
      exact: true,
    });
    await expect(
      member.getByRole("button", { name: "追加済み", exact: true }),
    ).toBeDisabled();
    failNext = failSnapshot;
    await remove.click();
    if (failSnapshot) {
      await expect(dialog.getByRole("alert")).toBeVisible();
      await dialog
        .getByRole("button", { name: "再読み込み", exact: true })
        .click();
    }
    await expect(remove).toHaveCount(0);
    await expect(
      member.getByRole("button", { name: "ともだちリストに追加", exact: true }),
    ).toBeEnabled();
    expect(removals).toBe(1);
    await member
      .getByRole("button", { name: "ともだちリストに追加", exact: true })
      .click();
    await expect(
      member.getByRole("button", { name: "追加済み", exact: true }),
    ).toBeDisabled();
    const saved = (await client().friends.list({})).friends.find(
      (friend) => friend.userId === peer.id,
    );
    if (!saved) throw new Error("Expected re-added member");
    friends.push({ id: saved.id, user: "demo-owner" });
  });
}
test("a selected friend is retained when a new contact pushes it past page one", async ({
  page,
}) => {
  const records = Array.from({ length: 50 }, (_, i) => ({
    id: `retained-${i}`,
    email: `retained-${i}@example.test`,
    name: `Retained ${i}`,
    image: null,
    userId: null,
    createdAt: "2030-01-01T00:00:00.000Z",
  }));
  const selected = records[49];
  let shifted = false,
    lookups = 0;
  await page.route("**/api/rpc/friends/list", async (route) => {
    const all = shifted
      ? [{ ...records[0], id: "new-contact", name: "New contact" }, ...records]
      : records;
    const values = all.slice(0, 50);
    await route.fulfill({
      json: {
        json: {
          friends: values,
          nextCursor: shifted
            ? { id: values[49].id, createdAt: values[49].createdAt }
            : null,
        },
      },
    });
  });
  await page.route("**/api/rpc/friends/get", async (route) => {
    lookups++;
    expect(route.request().postDataJSON().json.id).toBe(selected.id);
    await route.fulfill({ json: { json: { friend: selected } } });
  });
  const id = await project(),
    email = `shift-${crypto.randomUUID()}@example.test`;
  const invite = await client().invitations.create({
    projectId: id,
    email,
    operationId: crypto.randomUUID(),
  });
  await login(page, "demo-owner", `/?project=${id}`);
  await page
    .getByRole("button", { name: "プロジェクトの設定", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "プロジェクトの設定",
    exact: true,
  });
  const picker = dialog.getByLabel("ともだちリストから選ぶ", { exact: true });
  await picker.selectOption(selected.id);
  shifted = true;
  await client().friends.add({
    invitationId: invite.id,
    operationId: crypto.randomUUID(),
  });
  const added = (await client().friends.list({})).friends.find(
    (friend) => friend.email === email,
  );
  if (added) friends.push({ id: added.id, user: "demo-owner" });
  await expect.poll(() => lookups).toBeGreaterThan(0);
  await expect(picker).toHaveValue(selected.id);
  await expect(
    dialog.getByLabel("招待するメールアドレス", { exact: true }),
  ).toHaveCount(0);
});
test("a failed invitation that is accepted and revoked can be replaced with a fresh invitation", async ({
  page,
}) => {
  const id = await project();
  const savedMember = (await client().friends.list({})).friends.find(
    (friend) => friend.userId === "demo-member",
  );
  if (savedMember)
    await client().friends.remove({
      id: savedMember.id,
      operationId: crypto.randomUUID(),
    });
  let first = true;
  await page.route("**/api/rpc/invitations/create", async (route) => {
    const response = await route.fetch();
    if (!first) return route.fulfill({ response });
    first = false;
    const body = await response.json();
    await route.fulfill({
      response,
      json: {
        ...body,
        json: {
          ...body.json,
          mailStatus: "failed",
          mailRetryable: true,
          mailError: "テスト用の一時的な送信失敗",
        },
      },
    });
  });
  await login(page, "demo-owner", `/?project=${id}`);
  await page
    .getByRole("button", { name: "プロジェクトの設定", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "プロジェクトの設定",
    exact: true,
  });
  await dialog
    .getByLabel("招待するメールアドレス", { exact: true })
    .fill("member@example.test");
  await dialog
    .getByRole("button", { name: "招待メールを送信", exact: true })
    .click();
  const link = await dialog
    .getByLabel("招待リンク", { exact: true })
    .inputValue();
  await page
    .getByRole("dialog", { name: "ともだちリストに追加", exact: true })
    .getByRole("button", { name: "今回は追加しない", exact: true })
    .click();
  await client("demo-member").invitations.accept({
    token: new URL(link).hash.slice(8),
    operationId: crypto.randomUUID(),
  });
  await client("demo-member").projects.leave({
    projectId: id,
    operationId: crypto.randomUUID(),
  });
  await dialog
    .getByRole("button", { name: "招待メールを再試行", exact: true })
    .click();
  await expect(dialog.getByLabel("招待リンク", { exact: true })).toHaveCount(0);
  await dialog
    .getByRole("button", { name: "新しく招待する", exact: true })
    .click();
  await expect(
    dialog.getByLabel("招待リンク", { exact: true }),
  ).not.toHaveValue(link);
});
test("the receiving account joins its invitation and can save the inviter without sharing its friend list", async ({
  page,
}) => {
  const id = await project();
  const invite = await client().invitations.create({
    projectId: id,
    email: "member@example.test",
    operationId: crypto.randomUUID(),
  });
  await login(page, "demo-member");
  const list = await openFriends(page);
  const projectName =
    (await client().snapshot()).projects.find((p) => p.id === id)?.name ?? "";
  const row = list
    .locator(".friend-invitation")
    .filter({ hasText: projectName });
  await row.getByRole("button", { name: "参加する", exact: true }).click();
  const prompt = page.getByRole("dialog", {
    name: "ともだちリストに追加",
    exact: true,
  });
  await expect(
    prompt.getByText("owner@example.test", { exact: true }),
  ).toBeVisible();
  await prompt
    .getByRole("button", { name: "ともだちリストに追加", exact: true })
    .click();
  await expect(prompt).toHaveCount(0);
  const saved = (await client("demo-member").friends.list({})).friends.find(
    (f) => f.userId === "demo-owner",
  );
  expect(saved).toBeDefined();
  friends.push({ id: saved?.id ?? "", user: "demo-member" });
  expect(
    (await client("demo-outsider").friends.list({})).friends.some(
      (friend) => friend.id === saved?.id,
    ),
  ).toBe(false);
  await expect(
    list.locator(".friend-invitation").filter({ hasText: projectName }),
  ).toHaveCount(0);
  expect(
    (await client("demo-member").snapshot()).projects.some((p) => p.id === id),
  ).toBe(true);
  expect(invite.id).toBeTruthy();
});
test("invite links preserve explicit confirmation on the recipient screen", async ({
  page,
}) => {
  const id = await project(),
    invite = await client().invitations.create({
      projectId: id,
      email: "outsider@example.test",
      operationId: crypto.randomUUID(),
    });
  await login(
    page,
    "demo-outsider",
    `/#invite=${new URL(invite.url).hash.slice(8)}`,
  );
  const inviteDialog = page.getByRole("dialog", {
    name: "プロジェクトへの招待",
    exact: true,
  });
  await inviteDialog
    .getByRole("button", { name: "プロジェクトに参加", exact: true })
    .click();
  const prompt = page.getByRole("dialog", {
    name: "ともだちリストに追加",
    exact: true,
  });
  await expect(prompt).toBeVisible();
  await prompt
    .getByRole("button", { name: "今回は追加しない", exact: true })
    .click();
  expect((await client("demo-outsider").friends.list({})).friends).toHaveLength(
    0,
  );
  await expect(page).not.toHaveURL(/#invite=/);
});

for (const failSnapshot of [false, true]) {
  test(`invite-link friend opt-in refreshes the workspace without sync${failSnapshot ? " and retries only the failed read" : ""}`, async ({
    page,
  }) => {
    const previous = (
      await client("demo-member").friends.list({})
    ).friends.find((friend) => friend.userId === "demo-owner");
    if (previous)
      await client("demo-member").friends.remove({
        id: previous.id,
        operationId: crypto.randomUUID(),
      });
    const id = await project();
    const host = (await client().snapshot()).people.find(
      (person) => person.id === "demo-owner" && person.projectId === id,
    );
    if (!host) throw new Error("Expected project host");
    const invite = await client().invitations.create({
      projectId: id,
      email: "member@example.test",
      operationId: crypto.randomUUID(),
    });
    let failReads = false,
      additions = 0;
    await page.routeWebSocket(/\/api\/sync(?:\?|$)/, (socket) => {
      socket.onMessage((message) => {
        if (message === "ping") socket.send("pong");
      });
    });
    await page.route("**/api/rpc/snapshot", (route) => {
      if (failReads) {
        return route.fulfill({
          status: 503,
          json: {
            json: {
              defined: false,
              code: "SERVICE_UNAVAILABLE",
              status: 503,
              message: "Temporary snapshot outage",
            },
          },
        });
      }
      return route.continue();
    });
    await page.route("**/api/rpc/friends/add", async (route) => {
      additions++;
      const response = await route.fetch();
      failReads = failSnapshot;
      return route.fulfill({ response });
    });
    await login(
      page,
      "demo-member",
      `/#invite=${new URL(invite.url).hash.slice(8)}`,
    );
    await page
      .getByRole("dialog", { name: "プロジェクトへの招待", exact: true })
      .getByRole("button", { name: "プロジェクトに参加", exact: true })
      .click();
    const prompt = page.getByRole("dialog", {
      name: "ともだちリストに追加",
      exact: true,
    });
    const add = prompt.getByRole("button", {
      name: "ともだちリストに追加",
      exact: true,
    });
    await expect(add).toBeEnabled();
    await add.click();
    if (failSnapshot) {
      await expect(prompt.getByRole("alert")).toContainText(
        "追加は完了しました。",
      );
      const retry = prompt.getByRole("button", {
        name: "再読み込み",
        exact: true,
      });
      await expect(retry).toBeEnabled();
      await page.context().setOffline(true);
      await retry.click();
      await expect(prompt).toBeVisible();
      await expect(prompt.getByRole("alert")).toContainText("オンライン");
      expect(additions).toBe(1);
      await page.context().setOffline(false);
      failReads = false;
      await retry.click();
    }
    await expect(prompt).toHaveCount(0);
    expect(additions).toBe(1);
    await page
      .getByRole("button", { name: "プロジェクトの設定", exact: true })
      .click();
    const settings = page.getByRole("dialog", {
      name: "プロジェクトの設定",
      exact: true,
    });
    await expect(
      settings.getByRole("button", {
        name: `${host.name}をともだちリストに追加`,
        exact: true,
      }),
    ).toBeDisabled();
    const saved = (await client("demo-member").friends.list({})).friends.find(
      (friend) => friend.userId === host.id,
    );
    if (!saved) throw new Error("Expected saved inviter");
    friends.push({ id: saved.id, user: "demo-member" });
  });
}

test("member-row addition retries only its snapshot after a committed write and read failure", async ({
  page,
}) => {
  const api = client();
  const previous = (await api.friends.list({})).friends.find(
    (friend) => friend.userId === "demo-member",
  );
  if (previous)
    await api.friends.remove({
      id: previous.id,
      operationId: crypto.randomUUID(),
    });
  const peer = (await api.snapshot()).people.find(
    (person) => person.id === "demo-member",
  );
  if (!peer) throw new Error("Expected shared member");
  let failReads = false,
    additions = 0;
  await page.routeWebSocket(/\/api\/sync(?:\?|$)/, (socket) => {
    socket.onMessage((message) => {
      if (message === "ping") socket.send("pong");
    });
  });
  await page.route("**/api/rpc/snapshot", (route) => {
    if (failReads) {
      return route.fulfill({
        status: 503,
        json: {
          json: {
            defined: false,
            code: "SERVICE_UNAVAILABLE",
            status: 503,
            message: "Temporary snapshot outage",
          },
        },
      });
    }
    return route.continue();
  });
  await page.route("**/api/rpc/friends/add", async (route) => {
    additions++;
    const response = await route.fetch();
    failReads = true;
    await route.fulfill({ response });
  });
  await login(page, "demo-owner", "/?project=project-web");
  await page
    .getByRole("button", { name: "プロジェクトの設定", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "プロジェクトの設定",
    exact: true,
  });
  const button = dialog.getByRole("button", {
    name: `${peer.name}をともだちリストに追加`,
    exact: true,
  });
  await expect(button).toBeEnabled();
  await button.click();
  await expect(dialog.getByRole("alert")).toContainText("追加は完了しました。");
  const retry = dialog.getByRole("button", { name: "再読み込み", exact: true });
  await expect(retry).toBeEnabled();
  failReads = false;
  await retry.click();
  await expect(button).toBeDisabled();
  await expect(button).toContainText("追加済み");
  expect(additions).toBe(1);
  const saved = (await api.friends.list({})).friends.find(
    (friend) => friend.userId === peer.id,
  );
  if (!saved) throw new Error("Expected saved member");
  friends.push({ id: saved.id, user: "demo-owner" });
});
test("the local E2E server ignores a developer's mail settings", async ({
  request,
}) => {
  test.skip(
    !!process.env.E2E_BASE_URL,
    "Only the local E2E server is isolated",
  );
  const config = await (await request.get("/api/config")).json();
  expect(config.emailReady).toBe(false);
});
