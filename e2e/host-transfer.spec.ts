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
const fixtures: string[] = [];
test.afterEach(async () => {
  for (const id of fixtures.splice(0)) {
    // After a transfer the new host is the only one who may delete it.
    for (const user of ["demo-member", "demo-owner"]) {
      const done = await client(user)
        .projects.delete({ id, operationId: crypto.randomUUID() })
        .then(() => true)
        .catch(() => false);
      if (done) break;
    }
  }
});
async function sharedProject() {
  const name = `ホスト譲渡 ${crypto.randomUUID().slice(0, 6)}`;
  const project = await client().projects.create({
    workspaceId: "workspace-main",
    name,
    color: "#6686b0",
    operationId: crypto.randomUUID(),
  });
  fixtures.push(project.id);
  const invitation = await client().invitations.create({
    projectId: project.id,
    email: "member@example.test",
    operationId: crypto.randomUUID(),
  });
  await client("demo-member").invitations.accept({
    token: new URL(invitation.url).hash.slice("#invite=".length),
    operationId: crypto.randomUUID(),
  });
  return { id: project.id, name };
}
async function login(page: Page, id: string, user: string) {
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: user,
      url: test.info().project.use.baseURL,
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.goto(`/?project=${id}`);
  await expect(
    page.getByRole("button", { name: "プロジェクトの設定", exact: true }),
  ).toBeVisible();
}

test("the host hands the host role to another member, who is notified", async ({
  page,
}) => {
  const project = await sharedProject();
  await login(page, project.id, "demo-owner");
  await page
    .getByRole("button", { name: "プロジェクトの設定", exact: true })
    .click();
  const settings = page.getByRole("dialog", {
    name: "プロジェクトの設定",
    exact: true,
  });
  await expect(settings).toBeVisible();
  // Only other members get the button, never the host's own row.
  await expect(
    settings.getByRole("button", { name: /ホストを譲る/ }),
  ).toHaveCount(1);
  await settings
    .getByRole("button", { name: "佐藤 美咲にホストを譲る", exact: true })
    .click();
  const confirm = page.getByRole("dialog", {
    name: "ホストを譲る",
    exact: true,
  });
  await expect(confirm).toContainText("「佐藤 美咲」にホストを譲りますか？");
  await confirm
    .getByRole("button", { name: "キャンセル", exact: true })
    .click();
  await expect(confirm).toHaveCount(0);
  expect(
    (await client().snapshot()).projects.find((p) => p.id === project.id)
      ?.hostId,
  ).toBe("demo-owner");
  await settings
    .getByRole("button", { name: "佐藤 美咲にホストを譲る", exact: true })
    .click();
  await confirm.getByRole("button", { name: "譲る", exact: true }).click();
  await expect(confirm).toHaveCount(0);
  const hostRow = settings
    .locator(".member-row")
    .filter({ hasText: "佐藤 美咲" });
  await expect(hostRow).toContainText("ホスト");
  await expect(
    settings.locator(".member-row").filter({ hasText: "立 秀樹" }),
  ).toContainText("メンバー");
  // The previous host is no longer able to remove anyone.
  await expect(settings.getByRole("button", { name: /追放/ })).toHaveCount(0);
  await expect(
    settings.getByRole("button", { name: /ホストを譲る/ }),
  ).toHaveCount(0);
  expect(
    (await client("demo-member").snapshot()).projects.find(
      (p) => p.id === project.id,
    )?.hostId,
  ).toBe("demo-member");

  const peerContext = await page.context().browser()?.newContext();
  if (!peerContext) throw new Error("browser unavailable");
  try {
    const peer = await peerContext.newPage();
    await login(peer, project.id, "demo-member");
    await peer.getByRole("button", { name: /^通知 \d+件$/ }).click();
    const notifications = peer.getByRole("dialog", {
      name: "通知",
      exact: true,
    });
    await expect(notifications).toContainText("ホストの引き継ぎ");
    await expect(notifications).toContainText(
      `立 秀樹さんから、プロジェクト「${project.name}」のホストを引き継ぎました`,
    );
  } finally {
    await peerContext.close();
  }
});
