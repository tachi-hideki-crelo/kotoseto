import { readdir, readFile } from "node:fs/promises";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateRecurringTasks } from "../apps/server/src/recurring";
import {
  copyCategories,
  createCategory,
  deleteCategory,
} from "../packages/api/src/categories";
import type { Context, Env } from "../packages/api/src/context";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import {
  DEFAULT_LAYOUT,
  filterTasks,
  type LayoutSave,
  NO_CATEGORY,
  type Task,
  type TaskCreationFields,
  tokyoDate,
} from "../packages/shared/src/index";

let mf: Miniflare, db: D1Database;
const op = () => crypto.randomUUID();
const OWNER = "demo-owner",
  MEMBER = "demo-member",
  OUTSIDER = "demo-outsider";
function client(user = OWNER): AppRouterClient {
  return createORPCClient(
    new RPCLink({
      url: "http://localhost/api/rpc",
      fetch: async (request, init) => {
        const input = new Request(request, init);
        input.headers.set("Cookie", `taskroom_dev=${user}`);
        return mf.dispatchFetch(input.url, {
          method: input.method,
          headers: Object.fromEntries(input.headers),
          body: input.method === "GET" ? undefined : await input.arrayBuffer(),
        }) as unknown as Promise<Response>;
      },
    }),
  );
}
beforeAll(async () => {
  mf = new Miniflare({
    modules: [{ type: "ESModule", path: "apps/server/dist/index.js" }],
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: ["DB"],
    r2Buckets: ["FILES"],
    durableObjects: { SYNC: { className: "SyncRoom", useSQLite: true } },
    bindings: {
      APP_ENV: "development",
      APP_ORIGIN: "http://localhost",
      BETTER_AUTH_SECRET: "local-only-category-tests",
      OWNER_EMAIL: "owner@example.test",
    },
  });
  db = (await mf.getD1Database("DB")) as unknown as D1Database;
  for (const name of (await readdir("packages/db/migrations"))
    .filter((name) => name.endsWith(".sql"))
    .sort())
    for (const statement of (
      await readFile(`packages/db/migrations/${name}`, "utf8")
    )
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter(Boolean))
      await db.prepare(statement).run();
  for (const statement of (await readFile("scripts/seed.sql", "utf8"))
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean))
    await db.prepare(statement).run();
});
afterAll(async () => {
  await mf?.dispose();
});

// Hosted by the owner; the member joins when asked for.
async function project(withMember = true) {
  const { id } = await client().projects.create({
    workspaceId: "workspace-main",
    name: `カテゴリ ${op().slice(0, 6)}`,
    color: "#8b74c8",
    description: "",
    operationId: op(),
  });
  if (withMember)
    await db
      .prepare(
        "INSERT INTO project_members(project_id,user_id,role) VALUES(?,?,'member')",
      )
      .bind(id, MEMBER)
      .run();
  return id;
}
const look = { emoji: "🛒", color: "#62866b" };
async function category(projectId: string, name: string, user = OWNER) {
  return (
    await client(user).categories.create({
      projectId,
      name,
      ...look,
      operationId: op(),
    })
  ).id;
}
async function task(
  projectId: string,
  fields: Partial<TaskCreationFields> & { draftId?: string } = {},
  user = OWNER,
) {
  return (
    await client(user).tasks.create({
      title: "カテゴリのタスク",
      ...fields,
      projectId,
      operationId: op(),
    })
  ).id;
}
const read = async (id: string) => (await client().tasks.get({ id })).task;
const categoriesOf = async (id: string) => (await read(id)).categoryIds;
// What an app from before categories sends: everything but categoryIds.
function oldFields(saved: Task) {
  const { title, description, status, priority, assigneeId } = saved;
  const { startDate, startAt, dueDate, dueAt, id, version } = saved;
  return {
    ...{ title, description, status, priority, assigneeId },
    ...{ startDate, startAt, dueDate, dueAt, id, version },
  };
}
async function listed(projectId: string, user = OWNER) {
  return (await client(user).snapshot()).categories?.filter(
    (item) => item.projectId === projectId,
  );
}

describe("managing a project's categories", () => {
  it("lets every member create, change and order them, for all to see", async () => {
    const projectId = await project();
    const first = await category(projectId, "デザイン");
    const second = await category(projectId, " 買い物 ", MEMBER);
    expect(await listed(projectId, MEMBER)).toEqual([
      {
        id: first,
        projectId,
        name: "デザイン",
        position: 0,
        version: 1,
        ...look,
      },
      {
        id: second,
        projectId,
        name: "買い物",
        position: 1,
        version: 1,
        ...look,
      },
    ]);
    await client(MEMBER).categories.reorder({
      projectId,
      ids: [second, first],
      operationId: op(),
    });
    await client(MEMBER).categories.update({
      id: first,
      version: 1,
      name: "制作",
      emoji: "🎨",
      color: "#6686b0",
      operationId: op(),
    });
    expect(await listed(projectId)).toMatchObject([
      { id: second, position: 0 },
      { id: first, position: 1, name: "制作", emoji: "🎨", version: 2 },
    ]);
  });

  it("never lets a change overwrite one it did not see", async () => {
    const projectId = await project();
    const id = await category(projectId, "元の名前");
    const change = (name: string) =>
      client().categories.update({
        id,
        version: 1,
        name,
        ...look,
        operationId: op(),
      });
    const results = await Promise.allSettled([change("甲"), change("乙")]);
    expect(results.map((result) => result.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    await expect(change("丙")).rejects.toMatchObject({ code: "CONFLICT" });
    // Another list than the saved one.
    await category(projectId, "後から");
    await expect(
      client().categories.reorder({ projectId, ids: [id], operationId: op() }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("keeps names apart within a project only", async () => {
    const projectId = await project();
    const id = await category(projectId, "Web");
    const other = await category(projectId, "別の名前");
    for (const name of ["ｗｅｂ", "WEB\u200B"])
      await expect(category(projectId, name), name).rejects.toMatchObject({
        code: "CONFLICT",
        message: "同じ名前のカテゴリがすでにあります",
      });
    await expect(
      client().categories.update({
        id: other,
        version: 1,
        name: "web",
        ...look,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ message: "同じ名前のカテゴリがすでにあります" });
    // Its own name in another case is no clash.
    await client().categories.update({
      id,
      version: 1,
      name: "WEB",
      ...look,
      operationId: op(),
    });
    await category(await project(), "Web");
    const race = await Promise.allSettled([
      category(projectId, "同時"),
      category(projectId, "同時"),
    ]);
    expect(race.filter((item) => item.status === "fulfilled")).toHaveLength(1);
  });

  it("stops at 30, also for two at once and for a copy", async () => {
    const projectId = await project();
    for (let i = 0; i < 29; i++) await category(projectId, `分類${i}`);
    const race = await Promise.allSettled([
      category(projectId, "最後の1つ"),
      category(projectId, "入らない"),
    ]);
    expect(race.filter((item) => item.status === "fulfilled")).toHaveLength(1);
    await expect(category(projectId, "31個目")).rejects.toMatchObject({
      code: "BAD_REQUEST",
      message: "カテゴリは1つのプロジェクトに30個までです",
    });
    const target = await project();
    await category(target, "先にある");
    await expect(
      client().categories.copy({
        fromProjectId: projectId,
        projectId: target,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // All or nothing.
    expect(await listed(target)).toHaveLength(1);
  });

  it("refuses names, emojis and colors outside the rules", async () => {
    const projectId = await project();
    for (const change of [
      { name: "" },
      { name: "あ".repeat(21) },
      { name: "改\n行" },
      { emoji: "<script>" },
      { color: "url(x)" },
    ])
      await expect(
        client().categories.create({
          projectId,
          name: "名前",
          ...look,
          ...change,
          operationId: op(),
        }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // Twenty characters, each of them two units long in JavaScript.
    await category(await project(), "𠮷".repeat(20));
    // Markup is only text.
    await category(projectId, "<b>x</b>'; --");
    expect(await listed(projectId)).toMatchObject([{ name: "<b>x</b>'; --" }]);
  });

  it("refuses everyone outside the project, and deleting by anyone but the host", async () => {
    const projectId = await project();
    const id = await category(projectId, "社外秘");
    const mine = (
      await client(OUTSIDER).projects.create({
        workspaceId: "workspace-private",
        name: "外の人",
        color: "#8b74c8",
        description: "",
        operationId: op(),
      })
    ).id;
    const api = client(OUTSIDER).categories;
    const fields = { name: "侵入", ...look };
    for (const attempt of [
      () => api.create({ projectId, ...fields, operationId: op() }),
      () => api.update({ id, version: 1, ...fields, operationId: op() }),
      () => api.delete({ id, operationId: op() }),
      () => api.reorder({ projectId, ids: [id], operationId: op() }),
      () =>
        api.copy({
          fromProjectId: projectId,
          projectId: mine,
          operationId: op(),
        }),
      () => api.copy({ fromProjectId: mine, projectId, operationId: op() }),
    ])
      await expect(attempt()).rejects.toMatchObject({
        code: expect.stringMatching(/^(FORBIDDEN|NOT_FOUND)$/),
      });
    await expect(
      client("nobody").categories.create({
        projectId,
        ...fields,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(
      client(MEMBER).categories.delete({ id, operationId: op() }),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(JSON.stringify(await client(OUTSIDER).snapshot())).not.toContain(
      "社外秘",
    );
    expect(await listed(projectId)).toMatchObject([{ id, name: "社外秘" }]);
    // Someone who left no longer sees or changes them.
    await db
      .prepare("DELETE FROM project_members WHERE project_id=? AND user_id=?")
      .bind(projectId, MEMBER)
      .run();
    expect(await listed(projectId, MEMBER)).toEqual([]);
    await expect(
      client(MEMBER).categories.update({
        id,
        version: 1,
        ...fields,
        operationId: op(),
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("copies from another project in order, without names already there", async () => {
    const from = await project();
    const to = await project();
    for (const name of ["一", "二", "三"]) await category(from, name);
    await category(to, "二");
    const input = { fromProjectId: from, projectId: to, operationId: op() };
    expect(await client(MEMBER).categories.copy(input)).toEqual({ copied: 2 });
    // A resent request copies nothing twice.
    expect(await client(MEMBER).categories.copy(input)).toEqual({ copied: 2 });
    expect((await listed(to))?.map((item) => item.name)).toEqual([
      "二",
      "一",
      "三",
    ]);
    expect(await listed(from)).toHaveLength(3);
    expect(
      await client().categories.copy({ ...input, operationId: op() }),
    ).toEqual({ copied: 0 });
  });

  it("answers a request overtaken by its own resend like the resend", async () => {
    const projectId = await project();
    const from = await project();
    const source = await category(from, "元");
    const env = (await mf.getBindings()) as unknown as Env;
    // Runs `meanwhile` right before the first query that contains `text`.
    const context = (text = "", meanwhile = async () => {}) => {
      let waiting = Boolean(text);
      const prepare = (query: string) => {
        const statement = db.prepare(query);
        if (!waiting || !query.includes(text)) return statement;
        return {
          bind: (...values: unknown[]) => ({
            first: async () => {
              waiting = false;
              await meanwhile();
              return statement.bind(...values).first();
            },
          }),
        };
      };
      const DB = { prepare, batch: db.batch.bind(db) };
      return {
        env: { ...env, DB },
        user: { id: OWNER },
        waitUntil: () => {},
      } as unknown as Context;
    };
    const create = { projectId, name: "二重", ...look, operationId: op() };
    let first: unknown;
    const late = await createCategory(
      context("AS same", async () => {
        first = await createCategory(context(), create);
      }),
      create,
    );
    expect(late).toEqual(first);
    expect(await listed(projectId)).toHaveLength(1);

    const remove = { id: (first as { id: string }).id, operationId: op() };
    expect(
      await deleteCategory(
        context("WHERE c.id=?", async () => {
          await deleteCategory(context(), remove);
        }),
        remove,
      ),
    ).toEqual({ deleted: true });

    // One of the found ones is gone and another is there: as many as before.
    const swapped = await project();
    const doomed = await category(swapped, "消える方");
    const empty = await project();
    const swap = {
      fromProjectId: swapped,
      projectId: empty,
      operationId: op(),
    };
    await expect(
      copyCategories(
        context("COUNT(*) AS count", async () => {
          await client().categories.delete({ id: doomed, operationId: op() });
          await category(swapped, "増えた方");
        }),
        swap,
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await listed(empty)).toEqual([]);

    // The name is taken between the look at both lists and the copy.
    await expect(
      copyCategories(
        context("COUNT(*) AS count", async () => {
          const taken = await category(projectId, "元");
          await category(from, "代わり");
          await db
            .prepare("UPDATE task_categories SET position=9 WHERE id IN (?,?)")
            .bind(taken, source)
            .run();
        }),
        { fromProjectId: from, projectId, operationId: op() },
      ),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("answers a resent creation and deletion as before", async () => {
    const projectId = await project();
    const create = { projectId, name: "再送", ...look, operationId: op() };
    const made = await client().categories.create(create);
    expect(await client().categories.create(create)).toEqual(made);
    const change = {
      id: made.id,
      version: 1,
      name: "再送2",
      ...look,
      operationId: op(),
    };
    expect(await client().categories.update(change)).toEqual({ version: 2 });
    expect(await client().categories.update(change)).toEqual({ version: 2 });
    const remove = { id: made.id, operationId: op() };
    expect(await client().categories.delete(remove)).toEqual({ deleted: true });
    expect(await client().categories.delete(remove)).toEqual({ deleted: true });
    expect(await listed(projectId)).toEqual([]);
    // Even after the category itself is gone.
    expect(await client().categories.update(change)).toEqual({ version: 2 });
  });

  it("go with their project", async () => {
    const projectId = await project();
    await category(projectId, "消える");
    await client().projects.delete({ id: projectId, operationId: op() });
    expect(
      await db
        .prepare("SELECT COUNT(*) AS n FROM task_categories WHERE project_id=?")
        .bind(projectId)
        .first("n"),
    ).toBe(0);
  });
});

describe("categories on a task", () => {
  it("are saved, changed and read back everywhere a task is", async () => {
    const projectId = await project();
    const [a, b, c] = await Promise.all(
      ["一", "二", "三"].map((name) => category(projectId, name)),
    );
    const today = tokyoDate();
    const id = await task(projectId, { categoryIds: [a, b], dueDate: today });
    expect((await categoriesOf(id))?.sort()).toEqual([a, b].sort());
    const saved = await read(id);
    await client(MEMBER).tasks.update({
      ...oldFields(saved),
      categoryIds: [c],
      operationId: op(),
    });
    expect(await categoriesOf(id)).toEqual([c]);
    const day = await client().tasks.forDay({ date: today, projectId });
    expect(day.tasks.map((item) => item.categoryIds)).toEqual([[c]]);
    const card = await client().tasks.summaryDetails({
      projectId,
      card: "all",
    });
    expect(card.tasks.map((item) => item.categoryIds)).toEqual([[c]]);
    await client().tasks.setStatus({
      id,
      version: saved.version + 1,
      status: "done",
      operationId: op(),
    });
    const history = await client().tasks.history({ projectId });
    expect(history.tasks.map((item) => item.categoryIds)).toEqual([[c]]);
    for (const completedHistory of [true, false])
      expect(
        (await client().snapshot({ completedHistory })).tasks.find(
          (item) => item.id === id,
        )?.categoryIds,
      ).toEqual([c]);
    expect(await categoriesOf(await task(projectId))).toEqual([]);
  });

  it("stay when an older app saves the task", async () => {
    const projectId = await project();
    const a = await category(projectId, "残る");
    const id = await task(projectId, { categoryIds: [a] });
    await client().tasks.update({
      ...oldFields(await read(id)),
      title: "古いアプリ",
      operationId: op(),
    });
    expect(await read(id)).toMatchObject({
      title: "古いアプリ",
      categoryIds: [a],
    });
    await client().tasks.update({
      ...oldFields(await read(id)),
      categoryIds: [],
      operationId: op(),
    });
    expect(await categoriesOf(id)).toEqual([]);
  });

  it("are at most three, and only the project's own", async () => {
    const projectId = await project();
    const ids = await Promise.all(
      ["一", "二", "三", "四"].map((name) => category(projectId, name)),
    );
    const foreign = (
      await client(OUTSIDER).projects.create({
        workspaceId: "workspace-private",
        name: "よその人",
        color: "#8b74c8",
        description: "",
        operationId: op(),
      })
    ).id;
    const theirs = await category(foreign, "一", OUTSIDER);
    await expect(task(projectId, { categoryIds: ids })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
    await expect(
      task(projectId, { categoryIds: [ids[0], ids[0]] }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    // Dropped without a word, so the answer tells nothing about them. Nor does
    // the name of someone else's category lead to one's own.
    const id = await task(projectId, { categoryIds: [theirs, "gone", ids[1]] });
    expect(await categoriesOf(id)).toEqual([ids[1]]);
    const draft = await client().drafts.save({
      projectId,
      fields: { title: "下書き", categoryIds: [theirs] },
      operationId: op(),
    });
    expect(
      await categoriesOf(await task(projectId, { draftId: draft.id })),
    ).toEqual([]);
  });

  it("become the ones of the same names in another project", async () => {
    const from = await project();
    const to = await project();
    const shared = await category(from, "Web");
    const only = await category(from, "こちらだけ");
    const there = await category(to, "ｗｅｂ");
    const move = async (categoryIds?: string[]) => {
      const id = await task(from, { categoryIds: [shared, only] });
      await client().tasks.update({
        ...oldFields(await read(id)),
        ...(categoryIds ? { categoryIds } : {}),
        projectId: to,
        operationId: op(),
      });
      return categoriesOf(id);
    };
    expect(await move()).toEqual([there]);
    expect(await move([there])).toEqual([there]);
    expect(await move([shared])).toEqual([]);
    expect(await move([])).toEqual([]);
  });

  it("leave the tasks, series and nothing else when deleted", async () => {
    const projectId = await project();
    const gone = await category(projectId, "消す");
    const kept = await category(projectId, "残す");
    const id = await task(projectId, { categoryIds: [gone, kept] });
    await task(projectId, {
      categoryIds: [gone, kept],
      dueDate: tokyoDate(),
      recurrence: { unit: "day", interval: 1, advanceDays: 0 },
    });
    const before = await read(id);
    await client().categories.delete({ id: gone, operationId: op() });
    // The same version: someone editing the task can still save it.
    expect(await read(id)).toEqual({ ...before, categoryIds: [kept] });
    const [series] = (await client().recurringTasks.list({ projectId })).tasks;
    expect(series.template.categoryIds).toEqual([kept]);
    await client().tasks.update({
      ...oldFields(before),
      categoryIds: [gone, kept],
      operationId: op(),
    });
    expect(await categoriesOf(id)).toEqual([kept]);
  });

  it("never keep a category deleted at the same moment", async () => {
    const projectId = await project();
    for (let i = 0; i < 5; i++) {
      const gone = await category(projectId, `同時${i}`);
      const [made] = await Promise.all([
        task(projectId, { categoryIds: [gone] }),
        client().categories.delete({ id: gone, operationId: op() }),
      ]);
      expect(await categoriesOf(made)).toEqual([]);
    }
  });
});

describe("categories of drafts, memos and recurring tasks", () => {
  it("stay in a draft an older app saves, and reach the task it finishes", async () => {
    const projectId = await project();
    const a = await category(projectId, "下書き");
    const fields = { title: "書きかけ" };
    const draft = await client().drafts.save({
      projectId,
      fields: { ...fields, categoryIds: [a] },
      operationId: op(),
    });
    expect(draft.fields.categoryIds).toEqual([a]);
    const older = await client().drafts.save({
      id: draft.id,
      version: draft.version,
      projectId,
      fields: { title: "古いアプリ" },
      operationId: op(),
    });
    expect(older.fields).toMatchObject({
      title: "古いアプリ",
      recurrence: null,
      categoryIds: [a],
    });
    expect(
      await categoriesOf(await task(projectId, { draftId: draft.id })),
    ).toEqual([a]);
    // One without categories stays readable and without them.
    const plain = await client().drafts.save({
      projectId,
      fields,
      operationId: op(),
    });
    const again = await client().drafts.save({
      id: plain.id,
      version: plain.version,
      projectId,
      fields: { title: "2回目" },
      operationId: op(),
    });
    expect(again.fields).toMatchObject({ title: "2回目" });
    expect(again.fields.categoryIds).toBeUndefined();
    // Emptied on purpose by an app that knows them.
    const emptied = await client().drafts.save({
      projectId,
      fields: { ...fields, categoryIds: [a] },
      operationId: op(),
    });
    expect(
      await categoriesOf(
        await task(projectId, { draftId: emptied.id, categoryIds: [] }),
      ),
    ).toEqual([]);
  });

  it("are set when a memo becomes a task", async () => {
    const projectId = await project();
    const a = await category(projectId, "メモから");
    const note = await client().notes.create({
      title: "メモ",
      body: "",
      operationId: op(),
    });
    const { id } = await client().notes.convert({
      title: "メモ",
      noteId: note.id,
      noteVersion: 1,
      projectId,
      categoryIds: [a],
      operationId: op(),
    });
    expect(await categoriesOf(id)).toEqual([a]);
  });

  it("go to every task of a series, and can be changed for the coming ones", async () => {
    const projectId = await project();
    const a = await category(projectId, "毎日");
    const b = await category(projectId, "変更後");
    await task(projectId, {
      categoryIds: [a, "gone"],
      dueDate: tokyoDate(),
      recurrence: { unit: "day", interval: 1, advanceDays: 2 },
    });
    const made = (await client().snapshot()).tasks.filter(
      (item) => item.projectId === projectId,
    );
    expect(made.length).toBeGreaterThan(1);
    for (const item of made) expect(item.categoryIds).toEqual([a]);
    const series = async () =>
      (await client().recurringTasks.list({ projectId })).tasks[0];
    const edit = async (categoryIds?: string[]) => {
      const current = await series();
      const { title, description, priority, assigneeId } = current.template;
      await client().recurringTasks.update({
        ...{ title, description, priority, assigneeId },
        ...(categoryIds ? { categoryIds } : {}),
        advanceDays: 2,
        id: current.id,
        version: current.version,
        operationId: op(),
      });
      return (await series()).template.categoryIds;
    };
    expect(await edit()).toEqual([a]);
    expect(await edit([b, "gone"])).toEqual([b]);
    // The next one, added by the job.
    await db
      .prepare("UPDATE recurring_tasks SET next_add_date=? WHERE project_id=?")
      .bind(tokyoDate(), projectId)
      .run();
    const before = new Set(made.map((item) => item.id));
    const env = (await mf.getBindings()) as unknown as Env;
    expect(await generateRecurringTasks(env)).toBe(1);
    const added = (await client().snapshot()).tasks.filter(
      (item) => item.projectId === projectId && !before.has(item.id),
    );
    expect(added.map((item) => item.categoryIds)).toEqual([[b]]);
  });
});

describe("views limited to categories", () => {
  it("show the same tasks on the screen and in a day's list", async () => {
    const one = await project();
    const two = await project();
    const a = await category(one, "共通");
    const b = await category(two, "共通");
    const c = await category(two, "別");
    const date = "2031-03-04";
    for (const [projectId, categoryIds] of [
      [one, [a]],
      [two, [b, c]],
      [two, [c]],
      [one, []],
    ] as const)
      await task(projectId, { categoryIds: [...categoryIds], dueDate: date });
    const snapshot = await client().snapshot();
    const due = snapshot.tasks.filter((item) => item.dueDate === date);
    for (const [categoryIds, count] of [
      [[a], 2],
      [[c], 2],
      [[a, c], 3],
      [[NO_CATEGORY], 1],
      [[NO_CATEGORY, a], 3],
      [["gone"], 4],
      [[], 4],
    ] as const) {
      const view = {
        ...DEFAULT_LAYOUT.views[0],
        categoryIds: [...categoryIds],
      };
      const screen = filterTasks(
        due,
        view,
        OWNER,
        new Date(),
        snapshot.categories,
      );
      const day = await client().tasks.forDay({ date, view });
      expect(day.total, JSON.stringify(categoryIds)).toBe(count);
      expect(day.tasks.map((item) => item.id).sort()).toEqual(
        screen.map((item) => item.id).sort(),
      );
    }
    // In one project that has none of the chosen ones, nothing is shown.
    const view = { ...DEFAULT_LAYOUT.views[0], categoryIds: [c] };
    expect(
      (await client().tasks.forDay({ date, projectId: one, view })).total,
    ).toBe(0);
  });

  it("stay limited when an older app saves the layout", async () => {
    const projectId = await project();
    const a = await category(projectId, "ビュー");
    const save = async (layout: LayoutSave, platform: "web" | "mobile") => {
      await client().layout.save({
        workspaceId: "workspace-main",
        layout,
        platform,
        version: (await client().snapshot({ platform })).layoutVersion,
        operationId: op(),
      });
      return (await client().snapshot({ platform })).layout.views[0];
    };
    for (const platform of ["web", "mobile"] as const) {
      const [first, ...others] = DEFAULT_LAYOUT.views;
      const views = [{ ...first, categoryIds: [a] }, ...others];
      expect(
        (await save({ ...DEFAULT_LAYOUT, views }, platform)).categoryIds,
      ).toEqual([a]);
      const older = [{ ...first, title: "名前だけ変更" }, ...others];
      expect(
        await save({ ...DEFAULT_LAYOUT, views: older }, platform),
      ).toMatchObject({ title: "名前だけ変更", categoryIds: [a] });
      const cleared = [{ ...first, categoryIds: [] }, ...others];
      expect(
        (await save({ ...DEFAULT_LAYOUT, views: cleared }, platform))
          .categoryIds,
      ).toEqual([]);
    }
  });
});
