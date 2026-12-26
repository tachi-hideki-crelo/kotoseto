import type { Env } from "@taskroom/api/context";
import { planLimitsEnabled, planSql } from "@taskroom/api/plan";

interface Delivery {
  notificationId: string;
  deviceId: string;
  token: string;
  kind: "assignment" | "mention" | "due" | "completion" | "host" | "retention";
  attempts: number;
}
interface ExpoTicket {
  status: "ok" | "error";
  id?: string;
  details?: { error?: string };
}
const sendUrl = "https://exp.host/--/api/v2/push/send";
const receiptsUrl = "https://exp.host/--/api/v2/push/getReceipts";
// The Free plan allows 50 D1 queries per invocation. This Cron also runs up
// to 10 reminders; rejected tickets and receipts may each need two writes.
const batchSize = 7;
const receiptBatchSize = 4;

class ExpoPushHttpError extends Error {
  constructor(readonly status: number) {
    super(`ExpoPushHTTP${status}`);
  }
}

function nextAttempt(now: Date, attempt: number) {
  return new Date(
    now.getTime() + Math.min(60, 2 ** Math.min(attempt, 6)) * 60_000,
  ).toISOString();
}

async function postExpo<T>(
  env: Env,
  url: string,
  payload: unknown,
): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (env.EXPO_PUSH_ACCESS_TOKEN)
    headers.Authorization = `Bearer ${env.EXPO_PUSH_ACCESS_TOKEN}`;
  const response = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new ExpoPushHttpError(response.status);
  return response.json() as Promise<T>;
}

async function retry(env: Env, item: Delivery, now: Date) {
  await env.DB.prepare(
    "UPDATE push_deliveries SET state=?,next_attempt_at=?,receipt_id=NULL,updated_at=? WHERE notification_id=? AND device_id=?",
  )
    .bind(
      item.attempts >= 5 ? "failed" : "pending",
      nextAttempt(now, item.attempts),
      now.toISOString(),
      item.notificationId,
      item.deviceId,
    )
    .run();
}

async function fail(env: Env, item: Delivery, now: Date) {
  await env.DB.prepare(
    "UPDATE push_deliveries SET state='failed',updated_at=? WHERE notification_id=? AND device_id=? AND state='sending'",
  )
    .bind(now.toISOString(), item.notificationId, item.deviceId)
    .run();
}

async function checkReceipts(env: Env, now: Date) {
  const waiting = (
    await env.DB.prepare(
      `SELECT d.notification_id AS notificationId,d.device_id AS deviceId,d.receipt_id AS receiptId,d.next_attempt_at AS receiptExpiresAt,d.attempts FROM push_deliveries d WHERE d.state='awaiting' AND d.updated_at<=? ORDER BY d.updated_at LIMIT ${receiptBatchSize}`,
    )
      .bind(new Date(now.getTime() - 15 * 60_000).toISOString())
      .all<Delivery & { receiptId: string; receiptExpiresAt: string }>()
  ).results;
  if (!waiting.length) return;
  const response = await postExpo<{
    data?: Record<string, ExpoTicket>;
    errors?: unknown[];
  }>(env, receiptsUrl, { ids: waiting.map((item) => item.receiptId) });
  if (
    response.errors?.length ||
    !response.data ||
    typeof response.data !== "object"
  )
    throw new Error("ExpoPushReceiptsInvalid");
  for (const item of waiting) {
    const receipt = response.data[item.receiptId];
    if (!receipt) {
      // Rotate missing receipts behind other deliveries. next_attempt_at is
      // the fixed expiry for an accepted ticket, even as updated_at advances.
      await env.DB.prepare(
        "UPDATE push_deliveries SET state=CASE WHEN next_attempt_at<=? THEN 'failed' ELSE 'awaiting' END,updated_at=? WHERE notification_id=? AND device_id=? AND state='awaiting'",
      )
        .bind(
          now.toISOString(),
          now.toISOString(),
          item.notificationId,
          item.deviceId,
        )
        .run();
      continue;
    }
    if (receipt.status === "ok") {
      await env.DB.prepare(
        "UPDATE push_deliveries SET state='done',updated_at=? WHERE notification_id=? AND device_id=? AND state='awaiting'",
      )
        .bind(now.toISOString(), item.notificationId, item.deviceId)
        .run();
    } else if (receipt.details?.error === "DeviceNotRegistered") {
      // A newer registration may use the same installation ID with a new token.
      // The receipt expiry fixes the original send time even after poll rotation.
      const sentAt = new Date(
        new Date(item.receiptExpiresAt).getTime() - 24 * 3600_000,
      ).toISOString();
      await env.DB.prepare(
        "DELETE FROM push_devices WHERE id=? AND registered_at<? AND EXISTS(SELECT 1 FROM push_deliveries WHERE notification_id=? AND device_id=? AND receipt_id=? AND state='awaiting')",
      )
        .bind(
          item.deviceId,
          sentAt,
          item.notificationId,
          item.deviceId,
          item.receiptId,
        )
        .run();
      await env.DB.prepare(
        "UPDATE push_deliveries SET state='failed',updated_at=? WHERE notification_id=? AND device_id=? AND state='awaiting'",
      )
        .bind(now.toISOString(), item.notificationId, item.deviceId)
        .run();
    } else if (receipt.details?.error === "MessageRateExceeded") {
      await retry(env, item, now);
    } else {
      await env.DB.prepare(
        "UPDATE push_deliveries SET state='failed',updated_at=? WHERE notification_id=? AND device_id=?",
      )
        .bind(now.toISOString(), item.notificationId, item.deviceId)
        .run();
      console.warn(
        JSON.stringify({
          event: "push_receipt_failed",
          reason: receipt.details?.error ?? "unknown",
        }),
      );
    }
  }
}

export async function dispatchPush(env: Env, now = new Date()) {
  const timestamp = now.toISOString();
  const freshSince = new Date(now.getTime() - 24 * 3600_000).toISOString();
  // An interrupted send may already have reached Expo. Retrying it could display
  // the same notification twice, so leave the in-app notification as the source.
  await env.DB.prepare(
    "UPDATE push_deliveries SET state='failed',updated_at=? WHERE state='sending' AND next_attempt_at<=?",
  )
    .bind(timestamp, timestamp)
    .run();
  // A live, confirmed session of an account that is not suspended (a session can
  // outlive a suspension that raced a sign-in).
  const sessionGuard = (alias: string) =>
    `${env.APP_ENV === "development" ? `(${alias}.session_id='local' OR ` : ""}EXISTS(SELECT 1 FROM session s WHERE s.id=${alias}.session_id AND s.user_id=${alias}.user_id AND s.expires_at>? AND s.email_confirmed=1)${env.APP_ENV === "development" ? ")" : ""} AND NOT EXISTS(SELECT 1 FROM user su WHERE su.id=${alias}.user_id AND su.suspended_at IS NOT NULL)`;
  // The daily cleanup creates retention notices at 03:00 in Japan. They wait
  // for 9:00-21:00 there (0:00-12:00 UTC), both to be queued and to be sent.
  // By then nothing may be due for deletion any more: the plan limits were
  // switched off, the grace period is gone, or the host is back on Plus.
  const retentionGuard =
    planLimitsEnabled(env) && now.getUTCHours() < 12
      ? ` AND (n.kind<>'retention' OR EXISTS(SELECT 1 FROM projects gp WHERE gp.id=n.project_id AND gp.retention_grace_until IS NOT NULL AND (${planSql("gp.host_id", now)})='free'))`
      : " AND n.kind<>'retention'";
  // Only newly-created, unread notifications for currently authorized members are eligible.
  await env.DB.prepare(
    `INSERT OR IGNORE INTO push_deliveries(notification_id,device_id,state,attempts,next_attempt_at,updated_at) SELECT n.id,d.id,'pending',0,?,? FROM notifications n JOIN push_devices d ON d.user_id=n.user_id JOIN project_members m ON m.project_id=n.project_id AND m.user_id=n.user_id WHERE n.read_at IS NULL${retentionGuard} AND n.created_at>=? AND d.registered_at<=n.created_at AND ${sessionGuard("d")} AND NOT EXISTS(SELECT 1 FROM push_deliveries old WHERE old.notification_id=n.id AND old.device_id=d.id) ORDER BY n.created_at DESC LIMIT 100`,
  )
    .bind(timestamp, timestamp, freshSince, now.getTime())
    .run();
  const pending = (
    await env.DB.prepare(
      `SELECT d.notification_id AS notificationId,d.device_id AS deviceId,p.token,n.kind,d.attempts FROM push_deliveries d JOIN notifications n ON n.id=d.notification_id JOIN push_devices p ON p.id=d.device_id WHERE d.state='pending' AND d.next_attempt_at<=? AND d.attempts<5 AND n.created_at>=? AND p.user_id=n.user_id AND n.read_at IS NULL${retentionGuard} AND ${sessionGuard("p")} AND EXISTS(SELECT 1 FROM project_members m WHERE m.project_id=n.project_id AND m.user_id=n.user_id) ORDER BY d.next_attempt_at LIMIT ${batchSize}`,
    )
      .bind(timestamp, freshSince, now.getTime())
      .all<Delivery>()
  ).results;
  const claimed: Delivery[] = [];
  for (const item of pending) {
    // Registration can rotate after selection. Leave that delivery pending so
    // the next invocation reads its current token instead of sending to the old one.
    const updated = await env.DB.prepare(
      `UPDATE push_deliveries SET state='sending',attempts=attempts+1,next_attempt_at=?,updated_at=? WHERE notification_id=? AND device_id=? AND state='pending' AND next_attempt_at<=? AND EXISTS(SELECT 1 FROM notifications n JOIN push_devices p ON p.id=? AND p.token=? AND p.user_id=n.user_id JOIN project_members m ON m.project_id=n.project_id AND m.user_id=n.user_id WHERE n.id=? AND n.read_at IS NULL${retentionGuard} AND n.created_at>=? AND ${sessionGuard("p")}) RETURNING attempts`,
    )
      .bind(
        new Date(now.getTime() + 10 * 60_000).toISOString(),
        timestamp,
        item.notificationId,
        item.deviceId,
        timestamp,
        item.deviceId,
        item.token,
        item.notificationId,
        freshSince,
        now.getTime(),
      )
      .first<{ attempts: number }>();
    if (updated) claimed.push({ ...item, attempts: updated.attempts });
  }
  if (claimed.length) {
    try {
      const response = await postExpo<{
        data?: ExpoTicket[] | ExpoTicket;
        errors?: unknown[];
      }>(
        env,
        sendUrl,
        claimed.map((item) => ({
          to: item.token,
          title: "コトセト",
          body:
            item.kind === "mention"
              ? "メンションがあります"
              : item.kind === "completion"
                ? "メンバーがタスクを完了しました"
                : item.kind === "due"
                  ? "タスクの期限です"
                  : item.kind === "host"
                    ? "プロジェクトのホストを引き継ぎました"
                    : item.kind === "retention"
                      ? "完了したタスクの保存期間が変わります"
                      : "タスクが割り当てられました",
          data: { notificationId: item.notificationId },
          collapseId: item.notificationId,
          tag: item.notificationId,
          channelId: "updates",
          ttl: 3600,
        })),
      );
      const tickets = Array.isArray(response.data)
        ? response.data
        : claimed.length === 1 && response.data?.status
          ? [response.data]
          : null;
      if (response.errors?.length || tickets?.length !== claimed.length)
        throw new Error("ExpoPushTicketsInvalid");
      for (let index = 0; index < claimed.length; index++) {
        const item = claimed[index];
        const ticket = tickets[index];
        if (ticket.status === "ok" && typeof ticket.id === "string") {
          await env.DB.prepare(
            "UPDATE push_deliveries SET state='awaiting',receipt_id=?,next_attempt_at=?,updated_at=? WHERE notification_id=? AND device_id=? AND state='sending'",
          )
            .bind(
              ticket.id,
              new Date(now.getTime() + 24 * 3600_000).toISOString(),
              timestamp,
              item.notificationId,
              item.deviceId,
            )
            .run();
        } else if (ticket.details?.error === "DeviceNotRegistered") {
          const deleted = await env.DB.prepare(
            "DELETE FROM push_devices WHERE id=? AND registered_at<?",
          )
            .bind(item.deviceId, timestamp)
            .run();
          if (!deleted.meta.changes) await retry(env, item, now);
        } else {
          await retry(env, item, now);
          console.warn(
            JSON.stringify({
              event: "push_ticket_failed",
              reason: ticket.details?.error ?? "unknown",
            }),
          );
        }
      }
    } catch (error) {
      for (const item of claimed) {
        if (error instanceof ExpoPushHttpError && error.status === 429)
          await retry(env, item, now);
        else await fail(env, item, now);
      }
      console.warn(
        JSON.stringify({
          event: "push_send_failed",
          type: error instanceof Error ? error.name : "UnknownError",
        }),
      );
    }
  }
  await checkReceipts(env, now);
  return claimed.length;
}
