import { readFile } from "node:fs/promises";
import type { Env } from "@taskroom/api/context";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../packages/api/src/billing", async (original) => ({
  ...(await original<typeof import("../packages/api/src/billing")>()),
  resyncBilling: vi.fn(async () => 0),
  closeDueBilling: vi.fn(async () => 0),
}));
vi.mock("../apps/server/src/jobs", () => ({
  dailyMaintenance: vi.fn(async () => {}),
  weeklyBackup: vi.fn(async () => {}),
  reminders: vi.fn(async () => 0),
}));
vi.mock("../apps/server/src/recurring", () => ({
  generateRecurringTasks: vi.fn(async () => 0),
}));
vi.mock("../apps/server/src/file-deletions", () => ({
  cleanupDeletedFiles: vi.fn(async () => 0),
}));
vi.mock("../apps/server/src/push", () => ({
  dispatchPush: vi.fn(async () => {}),
}));
// Cron routing runs in Node here; Durable Object behavior is tested in Miniflare.
vi.mock("../apps/server/src/sync", () => ({ SyncRoom: class {} }));

import { cleanupDeletedFiles } from "../apps/server/src/file-deletions";
import worker from "../apps/server/src/index";
import {
  dailyMaintenance,
  reminders,
  weeklyBackup,
} from "../apps/server/src/jobs";
import { dispatchPush } from "../apps/server/src/push";
import { generateRecurringTasks } from "../apps/server/src/recurring";
import { closeDueBilling, resyncBilling } from "../packages/api/src/billing";

const env = {} as Env;
async function run(
  cron: string,
  recoveryAt?: string,
  scheduledTime = Date.now(),
) {
  let pending: Promise<unknown> | undefined;
  await worker.scheduled(
    { cron, scheduledTime } as ScheduledController,
    recoveryAt ? { ...env, BACKUP_RECOVERY_AT: recoveryAt } : env,
    {
      waitUntil(promise: Promise<unknown>) {
        pending = promise;
      },
    } as ExecutionContext,
  );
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
      "*/5 * * * *",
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

  it("runs a requested recovery only in its exact UTC minute alongside notifications", async () => {
    const at = "2026-10-10T01:00:00.000Z";
    const start = Date.parse(at);
    await run("* * * * *", at, start + 30000);
    expect(weeklyBackup).toHaveBeenCalledExactlyOnceWith({
      BACKUP_RECOVERY_AT: at,
    });
    expect(reminders).toHaveBeenCalledOnce();
    expect(dispatchPush).toHaveBeenCalledOnce();
    expect(dailyMaintenance).not.toHaveBeenCalled();

    for (const time of [start - 1, start + 60000, start + 86400000]) {
      vi.clearAllMocks();
      await run("* * * * *", at, time);
      expect(weeklyBackup).not.toHaveBeenCalled();
      expect(reminders).toHaveBeenCalledOnce();
      expect(dispatchPush).toHaveBeenCalledOnce();
    }
  });

  it("ignores invalid or ambiguous recovery dates", async () => {
    for (const at of [
      "not-a-date",
      "2026-10-10T01:00:00+00:00",
      "2026-10-10T01:00:30.000Z",
      "2026-02-31T01:00:00.000Z",
    ]) {
      vi.clearAllMocks();
      await run("* * * * *", at, Date.parse(at));
      expect(weeklyBackup).not.toHaveBeenCalled();
      expect(reminders).toHaveBeenCalledOnce();
      expect(dispatchPush).toHaveBeenCalledOnce();
    }
  });

  it("keeps notification jobs running and reports a failed recovery", async () => {
    const at = "2026-10-10T01:00:00.000Z";
    const logs = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(weeklyBackup).mockRejectedValueOnce(
      new Error("WeeklyBackupFailed:BackupExportHTTP401"),
    );
    try {
      await expect(run("* * * * *", at, Date.parse(at))).rejects.toThrow(
        "BackupRecoveryOrReminderFailed",
      );
      expect(reminders).toHaveBeenCalledOnce();
      expect(dispatchPush).toHaveBeenCalledOnce();
      expect(logs).toHaveBeenCalledWith(
        JSON.stringify({
          event: "scheduled_job_failed",
          job: "* * * * *",
          type: "BackupRecoveryOrReminderFailed",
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

it("runs recurring task generation separately without consuming the reminder/push invocation budget", async () => {
  const time = Date.parse("2026-10-31T15:00:00.000Z");
  await run("*/5 * * * *", undefined, time);
  expect(generateRecurringTasks).toHaveBeenCalledExactlyOnceWith(
    env,
    new Date(time),
  );
  expect(cleanupDeletedFiles).toHaveBeenCalledExactlyOnceWith(env);
  expect(resyncBilling).toHaveBeenCalledExactlyOnceWith(
    env,
    expect.any(Function),
    new Date(time),
  );
  expect(closeDueBilling).toHaveBeenCalledExactlyOnceWith(env, new Date(time));
  expect(reminders).not.toHaveBeenCalled();
  expect(dispatchPush).not.toHaveBeenCalled();
  expect(dailyMaintenance).not.toHaveBeenCalled();
  expect(weeklyBackup).not.toHaveBeenCalled();
});

it.each(["recurring", "files", "billing", "closures"])(
  "keeps the other job running when %s fails and redacts its error",
  async (job) => {
    const logs = vi.spyOn(console, "error").mockImplementation(() => {});
    const failure = new Error("private-storage-key-or-token");
    if (job === "recurring")
      vi.mocked(generateRecurringTasks).mockRejectedValueOnce(failure);
    else if (job === "files")
      vi.mocked(cleanupDeletedFiles).mockRejectedValueOnce(failure);
    else if (job === "billing")
      vi.mocked(resyncBilling).mockRejectedValueOnce(failure);
    else vi.mocked(closeDueBilling).mockRejectedValueOnce(failure);
    try {
      await expect(run("*/5 * * * *")).rejects.toThrow(
        "RecurringOrFileCleanupFailed",
      );
      expect(generateRecurringTasks).toHaveBeenCalledOnce();
      expect(cleanupDeletedFiles).toHaveBeenCalledOnce();
      expect(resyncBilling).toHaveBeenCalledOnce();
      expect(closeDueBilling).toHaveBeenCalledOnce();
      expect(logs).toHaveBeenCalledWith(
        JSON.stringify({
          event: "scheduled_job_failed",
          job: "*/5 * * * *",
          type: "RecurringOrFileCleanupFailed",
        }),
      );
      expect(JSON.stringify(logs.mock.calls)).not.toContain(failure.message);
    } finally {
      logs.mockRestore();
    }
  },
);
