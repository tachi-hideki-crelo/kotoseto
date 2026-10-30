import { readdir, readFile } from "node:fs/promises";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import { Miniflare } from "miniflare";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  cleanupProfileAvatars,
  uploadAvatar,
} from "../apps/server/src/profile-avatars";
import type { Context, Env } from "../packages/api/src/context";
import type { AppRouterClient } from "../packages/api/src/routers/index";
import { createDb } from "../packages/db/src/index";
import {
  MAX_AVATAR_SIZE,
  safeAvatarSource,
} from "../packages/shared/src/profile";

const png = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
    "base64",
  ),
);
const googleImage = "https://lh3.googleusercontent.com/a/test-photo";
let mf: Miniflare, db: D1Database, files: R2Bucket;
const op = () => crypto.randomUUID();
function client(user = "demo-owner"): AppRouterClient {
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
function upload(
  id: string = op(),
  user = "demo-owner",
  body = png,
  mime = "image/png",
  extra: Record<string, string> = {},
) {
  return mf.dispatchFetch("http://localhost/api/profile/avatar", {
    method: "POST",
    headers: {
      Cookie: `taskroom_dev=${user}`,
      "Content-Type": mime,
      "X-Upload-Id": id,
      ...extra,
    },
    body,
  });
}
function download(id: string, user = "demo-owner") {
  return mf.dispatchFetch(`http://localhost/api/profile/avatars/${id}`, {
    headers: { Cookie: `taskroom_dev=${user}` },
  });
}
async function save(
  fields: { name?: string | null; avatarId?: string | null; version?: number },
  user = "demo-owner",
) {
  return client(user).profile.save({
    name: null,
    avatarId: null,
    version: (await client(user).profile.get()).version,
    ...fields,
    operationId: op(),
  });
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
      BETTER_AUTH_SECRET: "local-only-profile-tests-secret",
      OWNER_EMAIL: "owner@example.test",
      // The capacity test fills 5GiB; the production default is now 100GiB.
      STORAGE_TOTAL_LIMIT_BYTES: "5368709120",
    },
  });
  db = (await mf.getD1Database("DB")) as unknown as D1Database;
  files = (await mf.getR2Bucket("FILES")) as unknown as R2Bucket;
  for (const name of (await readdir("packages/db/migrations"))
    .filter((name) => name.endsWith(".sql"))
    .sort()) {
    for (const statement of (
      await readFile(`packages/db/migrations/${name}`, "utf8")
    )
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter(Boolean))
      await db.prepare(statement).run();
  }
  for (const statement of (await readFile("scripts/seed.sql", "utf8"))
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean))
    await db.prepare(statement).run();
});
beforeEach(async () => {
  await db.batch([
    db.prepare("DELETE FROM user_profiles"),
    db.prepare("DELETE FROM profile_avatars"),
    db.prepare("DELETE FROM attachments WHERE id LIKE 'capacity-%'"),
    db
      .prepare(
        "UPDATE user SET name='Googleの名前',image=? WHERE id='demo-owner'",
      )
      .bind(googleImage),
  ]);
  const objects = await files.list({ prefix: "profiles/" });
  if (objects.objects.length)
    await files.delete(objects.objects.map((o) => o.key));
});
afterAll(async () => {
  await mf?.dispose();
});

describe("shared Google and custom profiles", () => {
  it("uses Google name/photo by default and keeps a custom profile after Google updates", async () => {
    const initial = await client().snapshot();
    expect(initial.user).toMatchObject({
      name: "Googleの名前",
      image: googleImage,
    });
    expect(initial.profile).toMatchObject({
      name: null,
      avatarId: null,
      version: 0,
      googleName: "Googleの名前",
      googleImage,
    });
    const id = op();
    expect((await upload(id)).status).toBe(200);
    await save({ name: "チームでの名前", avatarId: id });
    await db
      .prepare(
        "UPDATE user SET name='Googleで変更した名前',image='https://lh3.googleusercontent.com/a/new' WHERE id='demo-owner'",
      )
      .run();
    const mine = await client().snapshot(),
      peer = await client("demo-member").snapshot();
    expect(mine.user).toMatchObject({
      name: "チームでの名前",
      image: `/api/profile/avatars/${id}`,
    });
    expect(peer.people.find((p) => p.id === "demo-owner")).toMatchObject({
      name: mine.user.name,
      image: mine.user.image,
    });
    expect(mine.profile?.googleName).toBe("Googleで変更した名前");
    expect(peer.profile?.avatarId).toBeNull();
  });
  it("changes and resets name and photo independently", async () => {
    const id = op();
    await upload(id);
    await save({ name: "独自の名前", avatarId: id });
    await save({ name: null, avatarId: id });
    expect((await client().snapshot()).user).toMatchObject({
      name: "Googleの名前",
      image: `/api/profile/avatars/${id}`,
    });
    await save({ name: "独自の名前", avatarId: null });
    expect((await client().snapshot()).user).toMatchObject({
      name: "独自の名前",
      image: googleImage,
    });
  });
  it("replays a save once and rejects stale or changed operations", async () => {
    const input = {
      name: "一度だけ保存",
      avatarId: null,
      version: 0,
      operationId: op(),
    };
    expect(await client().profile.save(input)).toEqual({ version: 1 });
    expect(await client().profile.save(input)).toEqual({ version: 1 });
    await expect(
      client().profile.save({ ...input, name: "違う内容" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(
      client().profile.save({ ...input, operationId: op() }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await client().profile.get()).name).toBe("一度だけ保存");
  });
  it("validates names and stores SQL-looking names literally", async () => {
    for (const name of [
      "",
      " ",
      "x".repeat(61),
      "改行\nの名前",
      "null\u0000文字",
    ])
      await expect(
        client().profile.save({
          name,
          avatarId: null,
          version: 0,
          operationId: op(),
        }),
      ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const count = await db
      .prepare("SELECT COUNT(*) n FROM tasks")
      .first<{ n: number }>();
    await save({ name: "'; DELETE FROM tasks; --" });
    expect((await client().snapshot()).user.name).toBe(
      "'; DELETE FROM tasks; --",
    );
    expect(await db.prepare("SELECT COUNT(*) n FROM tasks").first()).toEqual(
      count,
    );
  });
  it("rejects linking another user's or an unfinished avatar", async () => {
    const id = op();
    await upload(id, "demo-member");
    await expect(save({ avatarId: id })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await db
      .prepare(
        "UPDATE profile_avatars SET user_id='demo-owner',ready=0 WHERE id=?",
      )
      .bind(id)
      .run();
    await expect(save({ avatarId: id })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    expect((await client().profile.get()).version).toBe(0);
  });
});
describe("private profile images", () => {
  it("only serves an active image to its owner or a shared-project member", async () => {
    const id = op();
    await upload(id);
    expect((await download(id)).status).toBe(404);
    await save({ avatarId: id });
    for (const user of ["demo-owner", "demo-member"]) {
      const response = await download(id, user);
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toBe("image/png");
      expect(response.headers.get("Cache-Control")).toBe("private, no-store");
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(png);
    }
    expect((await download(id, "demo-outsider")).status).toBe(404);
    expect((await download(id, "logged-out")).status).toBe(401);
    await db
      .prepare("DELETE FROM project_members WHERE user_id='demo-member'")
      .run();
    try {
      expect((await download(id, "demo-member")).status).toBe(404);
    } finally {
      await db
        .prepare(
          "INSERT INTO project_members(project_id,user_id,role) SELECT id,'demo-member','member' FROM projects WHERE workspace_id='workspace-main'",
        )
        .run();
    }
  });
  it("rejects untrusted files, excessive size, missing auth and cross-site upload", async () => {
    expect((await upload(op(), "logged-out")).status).toBe(401);
    expect((await upload("bad-id")).status).toBe(400);
    expect(
      (await upload(op(), "demo-owner", png, "image/svg+xml")).status,
    ).toBe(400);
    expect(
      (await upload(op(), "demo-owner", new Uint8Array([1, 2, 3]))).status,
    ).toBe(400);
    expect(
      (await upload(op(), "demo-owner", new Uint8Array(MAX_AVATAR_SIZE + 1)))
        .status,
    ).toBe(413);
    expect(
      (
        await upload(op(), "demo-owner", png, "image/png", {
          Origin: "https://evil.example",
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await db
          .prepare("SELECT COUNT(*) n FROM profile_avatars")
          .first<{ n: number }>()
      )?.n,
    ).toBe(0);
  });
  it("handles concurrent and repeated uploads without duplicating or overwriting", async () => {
    const id = op();
    const results = await Promise.all([upload(id), upload(id)]);
    expect(results.map((r) => r.status).sort()).toEqual(
      expect.arrayContaining([200]),
    );
    expect(results.every((r) => r.status === 200 || r.status === 409)).toBe(
      true,
    );
    expect((await upload(id)).status).toBe(200);
    expect((await upload(id, "demo-member")).status).toBe(409);
    expect(
      (
        await db
          .prepare("SELECT COUNT(*) n FROM profile_avatars WHERE id=?")
          .bind(id)
          .first<{ n: number }>()
      )?.n,
    ).toBe(1);
  });
  it("reserves storage before upload and includes avatars in the attachment capacity", async () => {
    await db
      .prepare(
        "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<256) INSERT INTO attachments(id,project_id,uploader_id,name,mime,size,object_key,hash,ready,created_at) SELECT 'capacity-'||x,'project-web','demo-owner','file.pdf','application/pdf',20971520,'capacity/'||x,'hash',1,'2026-01-01T00:00:00.000Z' FROM n",
      )
      .run();
    const totalLog = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect((await upload()).status).toBe(413);
      expect(totalLog).toHaveBeenCalledWith(
        JSON.stringify({ event: "storage_total_limit" }),
      );
    } finally {
      totalLog.mockRestore();
    }
    await db.prepare("DELETE FROM attachments WHERE id='capacity-256'").run();
    await db
      .prepare(
        "WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<10) INSERT INTO profile_avatars(id,user_id,mime,size,object_key,hash,ready,created_at) SELECT 'capacity-'||x,'demo-owner','image/png',2097152,'profiles/capacity/'||x,'hash',1,'2026-01-01T00:00:00.000Z' FROM n",
      )
      .run();
    expect((await upload()).status).toBe(413);
    // Give project-web a host with a large limit so only the app-wide total
    // (attachments + avatars) can be the reason this upload is refused.
    await db
      .prepare(
        "UPDATE projects SET host_id='demo-owner' WHERE id='project-web'",
      )
      .run();
    await db
      .prepare(
        "INSERT INTO storage_limits(user_id,bytes,updated_at) VALUES('demo-owner',10737418240,'2026-10-30T00:00:00.000Z') ON CONFLICT(user_id) DO UPDATE SET bytes=excluded.bytes",
      )
      .run();
    const attachment = await mf.dispatchFetch(
      "http://localhost/api/files/project-web",
      {
        method: "POST",
        headers: {
          Cookie: "taskroom_dev=demo-owner",
          "Content-Type": "application/pdf",
          "X-Upload-Id": op(),
          "X-File-Name": "file.pdf",
        },
        body: "%PDF-1.7\n",
      },
    );
    expect(attachment.status).toBe(403);
    expect(await attachment.text()).toContain(
      "現在アップロードを受け付けられません",
    );
    await db
      .prepare("DELETE FROM storage_limits WHERE user_id='demo-owner'")
      .run();
    await db
      .prepare("UPDATE projects SET host_id=NULL WHERE id='project-web'")
      .run();
  });
});
describe("profile upload recovery and retention", () => {
  function context(id: string, bucket: R2Bucket = files): Context {
    return {
      env: { DB: db, FILES: bucket } as Env,
      user: {
        id: "demo-owner",
        name: "Googleの名前",
        email: "owner@example.test",
        image: googleImage,
      },
      request: new Request("http://localhost/api/profile/avatar", {
        method: "POST",
        headers: { "X-Upload-Id": id, "Content-Type": "image/png" },
        body: png,
      }),
      local: true,
      db: createDb({ DB: db }),
      sessionId: "local",
      waitUntil: () => {},
    } as Context;
  }
  it("removes reservations after storage failure and permits retry", async () => {
    const id = op();
    const bucket = {
      put: async () => {
        throw new Error("storage failure");
      },
      delete: files.delete.bind(files),
    } as unknown as R2Bucket;
    await expect(uploadAvatar(context(id, bucket))).rejects.toThrow(
      "storage failure",
    );
    expect(
      await db
        .prepare("SELECT id FROM profile_avatars WHERE id=?")
        .bind(id)
        .first(),
    ).toBeNull();
    expect((await upload(id)).status).toBe(200);
  });
  it("preserves a ready image when the D1 response fails after its update committed", async () => {
    const id = op();
    const ctx = context(id);
    ctx.env.DB = {
      prepare(query: string) {
        const statement = db.prepare(query);
        if (query.startsWith("UPDATE profile_avatars SET ready=1"))
          return {
            bind(...values: unknown[]) {
              return {
                async run() {
                  await statement.bind(...values).run();
                  throw new Error("response lost");
                },
              };
            },
          };
        return statement;
      },
    } as unknown as D1Database;
    expect(await uploadAvatar(ctx)).toEqual({ id });
    await save({ avatarId: id });
    expect((await download(id)).status).toBe(200);
  });
  it("keeps active photos and cleans unused old objects within a bounded batch", async () => {
    const active = op(),
      unused = op();
    await upload(active);
    await upload(unused);
    await save({ avatarId: active });
    await db
      .prepare(
        "UPDATE profile_avatars SET created_at='2026-01-01T00:00:00.000Z'",
      )
      .run();
    await cleanupProfileAvatars(
      { DB: db, FILES: files } as Env,
      new Date("2026-10-11T00:00:00Z"),
    );
    expect(await files.head(`profiles/demo-owner/${active}`)).not.toBeNull();
    expect(await files.head(`profiles/demo-owner/${unused}`)).toBeNull();
    expect((await download(active)).status).toBe(200);
  });
  it("retains the object key after failed deletion and retries safely", async () => {
    const id = op();
    await upload(id);
    await db
      .prepare(
        "UPDATE profile_avatars SET created_at='2026-01-01T00:00:00.000Z'",
      )
      .run();
    const logs = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(
        cleanupProfileAvatars({
          DB: db,
          FILES: {
            delete: async () => {
              throw new Error("storage failure");
            },
          },
        } as unknown as Env),
      ).rejects.toThrow("ProfileAvatarCleanupFailed");
    } finally {
      logs.mockRestore();
    }
    expect(
      (
        await db
          .prepare("SELECT ready FROM profile_avatars WHERE id=?")
          .bind(id)
          .first<{ ready: number }>()
      )?.ready,
    ).toBe(2);
    await expect(save({ avatarId: id })).rejects.toMatchObject({
      code: "CONFLICT",
    });
    await cleanupProfileAvatars({ DB: db, FILES: files } as Env);
    expect(await files.head(`profiles/demo-owner/${id}`)).toBeNull();
  });
  it("rechecks a photo chosen after the cleanup query before deleting it", async () => {
    const id = op();
    await upload(id);
    await db
      .prepare(
        "UPDATE profile_avatars SET created_at='2026-01-01T00:00:00.000Z'",
      )
      .run();
    const guarded = {
      prepare(query: string) {
        const statement = db.prepare(query);
        if (query.startsWith("UPDATE profile_avatars SET ready=2"))
          return {
            bind(...values: unknown[]) {
              return {
                async first() {
                  await save({ avatarId: id });
                  return statement.bind(...values).first();
                },
              };
            },
          };
        return statement;
      },
    } as unknown as D1Database;
    await cleanupProfileAvatars({ DB: guarded, FILES: files } as Env);
    expect((await download(id)).status).toBe(200);
  });
});
it("allows only authenticated avatar paths and Google HTTPS photos in clients", () => {
  expect(safeAvatarSource(`/api/profile/avatars/${op()}`)).not.toBeNull();
  expect(safeAvatarSource(googleImage)).toBe(googleImage);
  for (const input of [
    "javascript:alert(1)",
    "data:image/svg+xml;base64,xxx",
    "https://evil.example/photo",
    "https://googleusercontent.com.evil.example/photo",
    "http://lh3.googleusercontent.com/a/test",
    "https://secret@lh3.googleusercontent.com/a/test",
    "/api/profile/avatars/------------------------------------",
  ])
    expect(safeAvatarSource(input)).toBeNull();
});
