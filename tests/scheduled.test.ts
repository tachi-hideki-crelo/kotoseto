import { readFile } from "node:fs/promises";
import type { Env } from "@taskroom/api/context";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../apps/server/src/jobs", () => ({
  dailyMaintenance: vi.fn(async () => {}),
  weeklyBackup: vi.fn(async () => {}),
  reminders: vi.fn(async () => 0),
}));
vi.mock("../apps/server/src/push", () => ({
  dispatchPush: vi.fn(async () => {}),
}));
// Cron routing runs in Node here; Durable Object behavior is tested in Miniflare.
vi.mock("../apps/server/src/sync", () => ({ SyncRoom: class {} }));

import worker from "../apps/server/src/index";
import {
  dailyMaintenance,
  reminders,
  weeklyBackup,
} from "../apps/server/src/jobs";
import { dispatchPush } from "../apps/server/src/push";

const env = {} as Env;
async function run(cron: string) {
  let pending: Promise<unknown> | undefined;
  await worker.scheduled({ cron } as ScheduledController, env, {
    waitUntil(promise: Promise<unknown>) {
      pending = promise;
    },
  } as ExecutionContext);
  expect(pending).toBeDefined();
  await pending;
}

beforeEach(() => vi.clearAllMocks());

describe("production Cron routing", () => {
  it("keeps daily cleanup separate from the weekly SQL export", async () => {
    const config = JSON.parse(
      await readFile("apps/server/wrangler.jsonc", "utf8"),
    ) as { triggers: { crons: string[] } };
    const [minute, daily, weekly] = config.triggers.crons;
    expect(config.triggers.crons).toEqual([
      "* * * * *",
      "0 18 * * *",
      // Cloudflare numbers weekdays from Sunday=1, so use the day name.
      "0 19 * * SAT",
    ]);

    await run(daily);
    expect(dailyMaintenance).toHaveBeenCalledExactlyOnceWith(env);
    expect(weeklyBackup).not.toHaveBeenCalled();
    expect(reminders).not.toHaveBeenCalled();
    expect(dispatchPush).not.toHaveBeenCalled();

    vi.clearAllMocks();
    await run(weekly);
    expect(weeklyBackup).toHaveBeenCalledExactlyOnceWith(env);
    expect(dailyMaintenance).not.toHaveBeenCalled();
    expect(reminders).not.toHaveBeenCalled();
    expect(dispatchPush).not.toHaveBeenCalled();

    vi.clearAllMocks();
    await run(minute);
    expect(reminders).toHaveBeenCalledExactlyOnceWith(env);
    expect(dispatchPush).toHaveBeenCalledExactlyOnceWith(env);
    expect(dailyMaintenance).not.toHaveBeenCalled();
    expect(weeklyBackup).not.toHaveBeenCalled();
  });

  it("reports a failed weekly export and preserves its failure status", async () => {
    const logs = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(weeklyBackup).mockRejectedValueOnce(
      new Error("WeeklyBackupFailed:BackupExportHTTP401"),
    );
    try {
      await expect(run("0 19 * * SAT")).rejects.toThrow(
        "WeeklyBackupFailed:BackupExportHTTP401",
      );
      expect(logs).toHaveBeenCalledWith(
        JSON.stringify({
          event: "scheduled_job_failed",
          job: "0 19 * * SAT",
          type: "WeeklyBackupFailed:BackupExportHTTP401",
        }),
      );
    } finally {
      logs.mockRestore();
    }
  });

  it("runs both minute jobs even when one fails", async () => {
    const logs = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(reminders).mockRejectedValueOnce(new Error("ReminderFailure"));
    try {
      await expect(run("* * * * *")).rejects.toThrow("ReminderOrPushFailed");
      expect(dispatchPush).toHaveBeenCalledExactlyOnceWith(env);
    } finally {
      logs.mockRestore();
    }
  });
});
