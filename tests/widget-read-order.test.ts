import type { Context } from "@taskroom/api/context";
import { readWidgets } from "@taskroom/api/mobile";
import { afterEach, expect, it, vi } from "vitest";

afterEach(() => vi.useRealTimers());

// The Android widget keeps the read with the later updatedAt (acceptsWidgetRead).
it("stamps a read that a completion overtook as older than the read made after it", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-31T09:00:00Z"));
  const task = { id: "task-one", title: "見本", projectId: "p1" };
  let done = false;
  let afterFirstList: (() => Promise<void>) | null = null;
  const prepare = (text: string) => ({
    bind: () => ({
      first: async () => null,
      all: async () => {
        // Every query takes a second, so a read spans the completion.
        vi.setSystemTime(Date.now() + 1000);
        if (!text.startsWith("SELECT t.id,t.title")) return { results: [] };
        const results = done ? [] : [task];
        const next = afterFirstList;
        afterFirstList = null;
        await next?.();
        return { results };
      },
    }),
  });
  const ctx = {
    env: { DB: { prepare }, PLAN_LIMITS_ENABLED: "false" },
    user: { id: "user-a" },
  } as unknown as Context;

  let refetched: Awaited<ReturnType<typeof readWidgets>> | undefined;
  afterFirstList = async () => {
    done = true;
    refetched = await readWidgets(ctx);
  };
  const overtaken = await readWidgets(ctx);

  expect(overtaken.slots[0].tasks).toHaveLength(1);
  expect(refetched?.slots[0].tasks).toHaveLength(0);
  expect(overtaken.updatedAt < (refetched?.updatedAt ?? "")).toBe(true);
});
