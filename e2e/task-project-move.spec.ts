import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { expect, test } from "@playwright/test";
import type { AppRouterClient } from "../packages/api/src/routers/index";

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

test("an existing task can be moved to another project from its dialog", async ({
  page,
}) => {
  const title = `移動テスト ${crypto.randomUUID().slice(0, 6)}`;
  const { id } = await client().tasks.create({
    title,
    projectId: "project-web",
    assigneeId: "demo-member",
    operationId: crypto.randomUUID(),
  });
  await page.context().addCookies([
    {
      name: "taskroom_dev",
      value: "demo-owner",
      url: test.info().project.use.baseURL ?? "http://127.0.0.1:8830",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);
  await page.goto("/?project=project-web");
  await page
    .getByRole("button", { name: `${title} Webサイト制作`, exact: true })
    .first()
    .click();
  const dialog = page.getByRole("dialog");
  const select = dialog.getByLabel("プロジェクト", { exact: true });
  await expect(select).toBeEnabled();
  await select.selectOption("project-brand");
  await expect(dialog.locator(".task-move-note")).toContainText(
    "「ブランドデザイン」に移動",
  );
  await dialog.getByRole("button", { name: "変更を保存", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const { task } = await client().tasks.get({ id });
  expect(task.projectId).toBe("project-brand");
  // The assignee is in both projects, so they stay assigned.
  expect(task.assigneeId).toBe("demo-member");
});
