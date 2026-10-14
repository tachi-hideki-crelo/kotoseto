import { Miniflare } from "miniflare";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { downloadNativeApk } from "../apps/server/src/native-apk";
import type { Env } from "../packages/api/src/context";
import {
  directApkKey,
  type NativeRelease,
} from "../packages/api/src/native-release";

const bytes = new TextEncoder().encode("signed-application-test-only");
const sha256 = "a".repeat(64);
const release: NativeRelease = {
  version: "0.1.22",
  versionCode: 23,
  packageName: "dev.crelo.kotoseto",
  sha256,
  downloadUrl: `https://taskroom.crelo1119.workers.dev/api/native/apk/0.1.22/${sha256}.apk`,
  notes: "更新",
};
let mf: Miniflare, env: Env;
beforeAll(async () => {
  mf = new Miniflare({
    modules: [{ type: "ESModule", path: "apps/server/dist/index.js" }],
    compatibilityDate: "2026-07-30",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: ["DB"],
    r2Buckets: ["FILES", "BACKUPS"],
    durableObjects: { SYNC: { className: "SyncRoom", useSQLite: true } },
    bindings: {
      APP_ENV: "production",
      APP_ORIGIN: "https://taskroom.crelo1119.workers.dev",
      ANDROID_RELEASE: JSON.stringify(release),
    },
  });
  const files = (await mf.getR2Bucket("FILES")) as unknown as R2Bucket;
  const key = directApkKey(release);
  if (!key) throw Error("Missing app key");
  await files.put(key, bytes);
  await files.put("private-attachment", "private");
  env = { FILES: files, ANDROID_RELEASE: JSON.stringify(release) } as Env;
});
afterAll(async () => {
  await mf.dispose();
});
it("streams the configured APK publicly with correct headers and no session", async () => {
  const response = await mf.dispatchFetch(release.downloadUrl);
  expect(response.status).toBe(200);
  expect(await response.text()).toBe(new TextDecoder().decode(bytes));
  expect(response.headers.get("Content-Type")).toBe(
    "application/vnd.android.package-archive",
  );
  expect(response.headers.get("Content-Length")).toBe(String(bytes.length));
  expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(response.headers.get("Content-Disposition")).toContain(
    'filename="kotoseto-0.1.22.apk"',
  );
  const head = await mf.dispatchFetch(release.downloadUrl, { method: "HEAD" });
  expect(head.status).toBe(200);
  expect(await head.text()).toBe("");
  expect(head.headers.get("Content-Length")).toBe(String(bytes.length));
});
it("supports bounded resume requests and rejects invalid ranges", async () => {
  const response = await mf.dispatchFetch(release.downloadUrl, {
    headers: { Range: "bytes=7-17" },
  });
  expect(response.status).toBe(206);
  expect(await response.text()).toBe(
    new TextDecoder().decode(bytes.slice(7, 18)),
  );
  expect(response.headers.get("Content-Range")).toBe(
    `bytes 7-17/${bytes.length}`,
  );
  for (const range of [
    "bytes=99999-",
    "bytes=9-2",
    "bytes=0-1,8-9",
    "bytes=-",
    "bytes=9007199254740999-",
  ])
    expect(
      (
        await mf.dispatchFetch(release.downloadUrl, {
          headers: { Range: range },
        })
      ).status,
    ).toBe(416);
});
it("never exposes arbitrary attachment keys, other checksums, old versions or query paths", async () => {
  for (const url of [
    release.downloadUrl.replace(sha256, "b".repeat(64)),
    release.downloadUrl.replace("0.1.22", "0.1.21"),
    `${release.downloadUrl}?key=private-attachment`,
    release.downloadUrl.replace(`${sha256}.apk`, "private-attachment"),
  ])
    expect((await mf.dispatchFetch(url)).status).toBe(404);
  expect(
    (await mf.dispatchFetch(release.downloadUrl, { method: "POST" })).status,
  ).not.toBe(200);
});
it("does not offer unsupported downloads to v1 or affected v2 clients", async () => {
  for (const suffix of ["", "?v=2", "?v=unknown"])
    expect(
      await (
        await mf.dispatchFetch(
          `https://taskroom.crelo1119.workers.dev/api/native/release${suffix}`,
        )
      ).json(),
    ).toEqual({ release: null });
});
it("offers the direct release to clients supporting the verified version three policy", async () => {
  expect(
    await (
      await mf.dispatchFetch(
        "https://taskroom.crelo1119.workers.dev/api/native/release?v=3",
      )
    ).json(),
  ).toEqual({ release });
});
it("reports missing or failing storage without exposing internals or an arbitrary key", async () => {
  const missing = {
    ...env,
    FILES: { head: async () => null } as unknown as R2Bucket,
  };
  expect(
    (await downloadNativeApk(new Request(release.downloadUrl), missing)).status,
  ).toBe(404);
  const bad = {
    ...env,
    FILES: {
      head: async () => {
        throw Error("sensitive-storage-token");
      },
    } as unknown as R2Bucket,
  };
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const response = await downloadNativeApk(
    new Request(release.downloadUrl),
    bad,
  );
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain("sensitive");
  expect(log.mock.calls.flat().join(" ")).not.toContain("sensitive");
  log.mockRestore();
});
