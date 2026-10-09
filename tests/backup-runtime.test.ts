import { Miniflare, Response as MiniflareResponse } from "miniflare";
import { describe, expect, it } from "vitest";

describe("backup in the Workers runtime", () => {
  it.each([false, true])(
    "stores direct exports and rejects download redirects (redirect=%s)",
    async (redirect) => {
      const requested: string[] = [];
      const runtime = new Miniflare({
        modules: [{ type: "ESModule", path: "apps/server/dist/index.js" }],
        compatibilityDate: "2026-07-30",
        compatibilityFlags: ["nodejs_compat"],
        r2Buckets: ["BACKUPS"],
        bindings: {
          BACKUP_API_TOKEN: "runtime-test-only-placeholder",
          CLOUDFLARE_ACCOUNT_ID: "test-account",
          D1_DATABASE_ID: "test-db",
        },
        outboundService: async (request: { url: string }) => {
          requested.push(request.url);
          if (request.url.endsWith("/export"))
            return new MiniflareResponse(
              JSON.stringify({
                success: true,
                result: {
                  status: "complete",
                  result: {
                    signed_url: "https://backup.example.test/export.sql",
                  },
                },
              }),
              { headers: { "Content-Type": "application/json" } },
            );
          if (request.url === "https://backup.example.test/export.sql")
            return redirect
              ? new MiniflareResponse(null, {
                  status: 302,
                  headers: { Location: "https://untrusted.example.test/" },
                })
              : new MiniflareResponse("-- runtime test SQL");
          throw new Error("Unexpected backup request");
        },
      });
      try {
        await (await runtime.getWorker()).scheduled({ cron: "0 19 * * SAT" });
        const objects = await (await runtime.getR2Bucket("BACKUPS")).list({
          prefix: "daily/",
        });
        expect(objects.objects).toHaveLength(redirect ? 0 : 1);
        if (!redirect) {
          const object = await (await runtime.getR2Bucket("BACKUPS")).get(
            objects.objects[0].key,
          );
          expect(await object?.text()).toBe("-- runtime test SQL");
        }
        expect(requested).toEqual([
          "https://api.cloudflare.com/client/v4/accounts/test-account/d1/database/test-db/export",
          "https://backup.example.test/export.sql",
        ]);
      } finally {
        await runtime.dispose();
      }
    },
  );

  it.each([401, 403])(
    "checks both authorization endpoints after export HTTP %s in the Workers runtime",
    async (status) => {
      const requested: string[] = [];
      const runtime = new Miniflare({
        modules: [{ type: "ESModule", path: "apps/server/dist/index.js" }],
        compatibilityDate: "2026-07-30",
        compatibilityFlags: ["nodejs_compat"],
        r2Buckets: ["BACKUPS"],
        bindings: {
          BACKUP_API_TOKEN: "runtime-test-only-placeholder",
          CLOUDFLARE_ACCOUNT_ID: "test-account",
          D1_DATABASE_ID: "test-db",
        },
        outboundService: async (request: { url: string }) => {
          requested.push(request.url);
          if (request.url.endsWith("/export"))
            return new MiniflareResponse(
              JSON.stringify({ success: false, errors: [{ code: 10000 }] }),
              { status },
            );
          if (request.url.endsWith("/tokens/verify"))
            return new MiniflareResponse(
              JSON.stringify({ success: true, result: { status: "active" } }),
            );
          return new MiniflareResponse(
            JSON.stringify({ success: true, result: { uuid: "test-db" } }),
          );
        },
      });
      try {
        const bucket = await runtime.getR2Bucket("BACKUPS");
        await bucket.put("daily/2026-01-01.sql", "-- previous test copy");
        await (await runtime.getWorker()).scheduled({ cron: "0 19 * * SAT" });
        expect(requested).toEqual([
          "https://api.cloudflare.com/client/v4/accounts/test-account/d1/database/test-db/export",
          "https://api.cloudflare.com/client/v4/user/tokens/verify",
          "https://api.cloudflare.com/client/v4/accounts/test-account/d1/database/test-db?fields=uuid",
        ]);
        expect(
          (await bucket.list({ prefix: "daily/" })).objects.map(
            (object) => object.key,
          ),
        ).toEqual(["daily/2026-01-01.sql"]);
      } finally {
        await runtime.dispose();
      }
    },
  );
});
