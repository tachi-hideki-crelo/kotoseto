import {
  providerTokensByUser,
  revokeFetchCost,
  revokeProviderTokens,
} from "@taskroom/api/account";
import type { Env } from "@taskroom/api/context";
import { planLimitsEnabled } from "@taskroom/api/plan";
import { confirmationEnabled } from "@taskroom/auth/email";
import { CONFIRMATION_WINDOW } from "@taskroom/auth/login-confirmation";
import {
  ATTACHMENT_RETENTION_MS,
  UNUSED_ATTACHMENT_RETENTION_MS,
} from "@taskroom/shared";
import { cleanupProfileAvatars } from "./profile-avatars";
import {
  expiredTasks,
  mailRetentionNotices,
  reconcileRetention,
} from "./retention";

export async function reminders(env: Env, now = new Date()) {
  // Share one free-tier D1 invocation budget with dispatchPush in the minute Cron.
  const batchSize = 10;
  const due = await env.DB.prepare(
    `SELECT t.id,t.project_id,t.assignee_id,t.title,t.remind_at FROM tasks t JOIN project_members m ON m.project_id=t.project_id AND m.user_id=t.assignee_id WHERE t.status!='done' AND t.remind_at<=? AND NOT EXISTS(SELECT 1 FROM notifications n WHERE n.event_key='due:'||t.id||':'||t.assignee_id||':'||t.remind_at) LIMIT ${batchSize}`,
  )
    .bind(now.toISOString())
    .all<{
      id: string;
      project_id: string;
      assignee_id: string;
      title: string;
      remind_at: string;
    }>();
  if (due.results.length)
    await env.DB.batch(
      due.results.map((t) =>
        env.DB.prepare(
          "INSERT OR IGNORE INTO notifications(id,user_id,project_id,kind,task_id,title,event_key,created_at) SELECT ?,t.assignee_id,t.project_id,'due',t.id,t.title,'due:'||t.id||':'||t.assignee_id||':'||t.remind_at,? FROM tasks t JOIN project_members m ON m.project_id=t.project_id AND m.user_id=t.assignee_id WHERE t.id=? AND t.project_id=? AND t.assignee_id=? AND t.remind_at=? AND t.status!='done' AND t.remind_at<=?",
        ).bind(
          crypto.randomUUID(),
          now.toISOString(),
          t.id,
          t.project_id,
          t.assignee_id,
          t.remind_at,
          now.toISOString(),
        ),
      ),
    );
  for (const projectId of new Set(due.results.map((t) => t.project_id)))
    await env.SYNC.get(env.SYNC.idFromName(projectId)).fetch(
      "https://sync.internal/publish",
      { method: "POST" },
    );
  await env.DB.prepare("DELETE FROM request_limits WHERE expires_at<?")
    .bind(now.getTime())
    .run();
  return due.results.length;
}
export async function cleanupAttachments(env: Env, now = new Date()) {
  // Sized so the whole daily maintenance (including the unconfirmed-account
  // and closed-report steps) stays within the free plan's 50 D1 statements per
  // invocation. Each file takes two statements. That is with the plan limits
  // off. Switching them on (Workers Paid only) adds up to 22 D1 queries and 10
  // mail fetches: the batch of reconcileRetention, then in retention_mail one
  // read, and a reservation and a batch for each of the 10 hosts. D1 counts a
  // batch as one query, whatever it holds.
  const cleanupBatchSize = 12;
  const expiredAt = new Date(
    now.getTime() - ATTACHMENT_RETENTION_MS,
  ).toISOString();
  const expiredMessages = await env.DB.prepare(
    "DELETE FROM attachment_links WHERE target_type='message' AND EXISTS(SELECT 1 FROM messages m WHERE m.id=attachment_links.target_id AND m.created_at<=?)",
  )
    .bind(expiredAt)
    .run();
  const expiredTasks = await env.DB.prepare(
    "DELETE FROM attachment_links WHERE target_type='task' AND EXISTS(SELECT 1 FROM tasks t WHERE t.id=attachment_links.target_id AND t.status='done' AND COALESCE(t.completed_at,t.updated_at)<=?)",
  )
    .bind(expiredAt)
    .run();
  const old = await env.DB.prepare(
    `SELECT id,object_key FROM attachments a WHERE created_at<? AND NOT EXISTS(SELECT 1 FROM attachment_links l WHERE l.attachment_id=a.id) LIMIT ${cleanupBatchSize}`,
  )
    .bind(
      new Date(now.getTime() - UNUSED_ATTACHMENT_RETENTION_MS).toISOString(),
    )
    .all<{ id: string; object_key: string }>();
  let failed = false;
  let deleted = 0;
  for (const file of old.results) {
    try {
      // Claim in D1 before deleting R2. Task/message writes recheck ready=1 in their batch.
      const claimed = await env.DB.prepare(
        "UPDATE attachments SET ready=2 WHERE id=? AND NOT EXISTS(SELECT 1 FROM attachment_links WHERE attachment_id=?) RETURNING id",
      )
        .bind(file.id, file.id)
        .first();
      if (!claimed) continue;
      await env.FILES.delete(file.object_key);
      await env.DB.prepare("DELETE FROM attachments WHERE id=? AND ready=2")
        .bind(file.id)
        .run();
      deleted++;
    } catch {
      failed = true;
      console.warn(
        JSON.stringify({
          event: "attachment_cleanup_failed",
          attachmentId: file.id,
        }),
      );
    }
  }
  console.info(
    JSON.stringify({
      event: "attachment_cleanup_completed",
      expiredMessageLinks: expiredMessages.meta.changes,
      expiredTaskLinks: expiredTasks.meta.changes,
      deletedObjects: deleted,
      possibleBacklog: old.results.length === cleanupBatchSize,
    }),
  );
  if (failed) throw new Error("AttachmentCleanupFailed");
}
export async function cleanupCompletedTasks(env: Env, now = new Date()) {
  // Three bulk statements share one transaction and fit the daily job's D1
  // invocation budget. Recheck status/anniversary in the transaction so a task
  // reopened or completed again before this batch is never removed accidentally.
  const batchSize = 2000;
  const { matching, oldest, values } = expiredTasks(env, now, batchSize);
  try {
    // Must succeed first: deleting by yesterday's tiers could remove the
    // history of a host who has bought Plus since.
    if (planLimitsEnabled(env)) await reconcileRetention(env, now);
    const results = await env.DB.batch([
      env.DB.prepare(
        `DELETE FROM notifications WHERE task_id IN (${oldest})`,
      ).bind(...values),
      env.DB.prepare(
        `DELETE FROM attachment_links WHERE target_type='task' AND target_id IN (${oldest})`,
      ).bind(...values),
      env.DB.prepare(`DELETE FROM tasks WHERE id IN (${oldest})`).bind(
        ...values,
      ),
    ]);
    const backlog = await env.DB.prepare(`SELECT 1 FROM (${matching}) LIMIT 1`)
      .bind(...values)
      .first();
    const deleted = results[2].meta.changes;
    console.info(
      JSON.stringify({
        event: "completed_task_cleanup_completed",
        deletedTasks: deleted,
        possibleBacklog: !!backlog,
      }),
    );
    if (backlog)
      console.warn(
        JSON.stringify({ event: "completed_task_cleanup_backlog", batchSize }),
      );
    return deleted;
  } catch {
    console.error(JSON.stringify({ event: "completed_task_cleanup_failed" }));
    throw new Error("TaskCleanupFailed");
  }
}

// Foreign keys to user that have no ON DELETE CASCADE/SET NULL. An account
// referenced by any of these is never deleted, so the cleanup cannot fail on a
// constraint. A test compares this list with the real schema.
export const USER_RESTRICT_REFERENCES = [
  ["workspaces", "owner_id"],
  ["workspace_members", "user_id"],
  ["projects", "host_id"],
  ["project_members", "user_id"],
  ["tasks", "assignee_id"],
  ["messages", "author_id"],
  ["attachments", "uploader_id"],
  ["page_layouts", "user_id"],
  ["mobile_page_layouts", "user_id"],
  ["notifications", "user_id"],
  ["invitations", "inviter_id"],
] as const;

// Open registration lets bots create accounts that never pass an emailed code.
// They cannot reach app data, so remove them after a week. Invitation-era and
// code-confirmed accounts, and anything that owns or is part of shared data,
// stay. Session/account rows cascade, so the Google and Apple tokens of the
// candidates are read first and revoked, best effort, only for the accounts
// the delete removed. The delete repeats the whole condition, so an account
// confirmed since the candidates were picked stays and keeps its tokens.
// Up to 200 accounts a day; keep this above DAILY_SIGNUP_CAP (packages/auth)
// so the cleanup keeps pace if that cap is raised.
//
// The Workers Free plan allows 50 subrequests per invocation, shared by the
// whole daily maintenance: the attachment and avatar steps can make up to 17
// R2 calls before this one. 20 revoke fetches leave room for those and a
// margin. (retention_mail's subrequests come on top only with the plan limits
// on, which needs Workers Paid.) An account whose worst-case revoke cost no
// longer fits is not deleted this run; candidates are taken oldest first, so it
// comes first tomorrow. One whose cost alone exceeds the budget is kept and
// skipped. Accounts without tokens cost nothing and are always deleted.
export const CLEANUP_REVOKE_FETCH_BUDGET = 20;
export async function cleanupUnconfirmedUsers(env: Env, now = new Date()) {
  // A suspended account is kept: deleting it would lift the suspension and
  // free the email address for a new sign-up.
  // Without login codes sessions are confirmed automatically and
  // login_confirmed_at is never set, so every real user would look unused.
  if (!confirmationEnabled(env)) return;
  const unused = USER_RESTRICT_REFERENCES.map(
    ([table, column]) =>
      `NOT EXISTS(SELECT 1 FROM ${table} r WHERE r.${column}=user.id)`,
  )
    .concat(
      "NOT EXISTS(SELECT 1 FROM session s WHERE s.user_id=user.id AND s.email_confirmed=1)",
      // Someone mid-login holds an unexpired pending session; deleting them
      // would void the code they were just sent.
      "NOT EXISTS(SELECT 1 FROM session s WHERE s.user_id=user.id AND s.expires_at>?)",
    )
    .join(" AND ");
  const condition = `login_confirmed_at IS NULL AND invited_era=0 AND suspended_at IS NULL AND created_at<=? AND ${unused}`;
  const values = [now.getTime() - 7 * 86_400_000, now.getTime()];
  const candidates = (
    await env.DB.prepare(
      `SELECT id FROM user WHERE ${condition} ORDER BY created_at,id LIMIT 200`,
    )
      .bind(...values)
      .all<{ id: string }>()
  ).results.map(({ id }) => id);
  if (!candidates.length) return;
  const tokens = await providerTokensByUser(env, candidates);
  let spent = 0;
  let full = false;
  let oversized = 0;
  const chosen = candidates.filter((id) => {
    const found = tokens.get(id);
    const cost = found ? revokeFetchCost(env, found) : 0;
    if (!cost) return true;
    // One account that alone exceeds the budget can never fit: skip it so it
    // does not hold back every newer candidate.
    if (cost > CLEANUP_REVOKE_FETCH_BUDGET) {
      oversized++;
      return false;
    }
    // Stop at the first that does not fit, so the order stays oldest first.
    if (full || spent + cost > CLEANUP_REVOKE_FETCH_BUDGET) {
      full = true;
      return false;
    }
    spent += cost;
    return true;
  });
  // These stay in the oldest-first window, so a growing count needs a look.
  if (oversized)
    console.warn(
      JSON.stringify({ event: "cleanup_revoke_oversized", count: oversized }),
    );
  if (!chosen.length) return;
  // Only accounts whose stored tokens are still the ones read are deleted, so
  // the tokens revoked below are the ones deleted. A token stored in between
  // (a sign-in, a native-token call) keeps the account for the next run.
  // Stored tokens are encrypted with a fresh IV, so every value is distinct.
  const read = [""];
  for (const id of chosen) {
    const found = tokens.get(id);
    if (!found) continue;
    read.push(...found.google);
    for (const row of found.apple)
      read.push(row.refresh_token ?? row.access_token ?? "");
  }
  const deleted = (
    await env.DB.prepare(
      `DELETE FROM user WHERE id IN (SELECT value FROM json_each(?)) AND ${condition} AND NOT EXISTS(SELECT 1 FROM account a WHERE a.user_id=user.id AND a.provider_id IN ('google','apple') AND coalesce(a.refresh_token,a.access_token,'') NOT IN (SELECT value FROM json_each(?))) RETURNING id`,
    )
      .bind(JSON.stringify(chosen), ...values, JSON.stringify(read))
      .all<{ id: string }>()
  ).results.flatMap(({ id }) => {
    const found = tokens.get(id);
    return found ? [found] : [];
  });
  await revokeProviderTokens(env, {
    google: deleted.flatMap(({ google }) => google),
    apple: deleted.flatMap(({ apple }) => apple),
  });
}

// Reports are the operator's record; a year after being closed they go.
export async function cleanupClosedReports(env: Env, now = new Date()) {
  try {
    await env.DB.prepare(
      "DELETE FROM reports WHERE status<>'open' AND closed_at IS NOT NULL AND closed_at<?",
    )
      .bind(new Date(now.getTime() - 365 * 86_400_000).toISOString())
      .run();
  } catch {
    console.error(JSON.stringify({ event: "report_cleanup_failed" }));
    throw new Error("ReportCleanupFailed");
  }
}

export async function dailyMaintenance(env: Env) {
  const failed: string[] = [];
  for (const step of [
    { name: "completed_tasks", run: cleanupCompletedTasks },
    { name: "retention_mail", run: mailRetentionNotices },
    { name: "attachments", run: cleanupAttachments },
    { name: "mobile", run: cleanupMobile },
    { name: "profile_avatars", run: cleanupProfileAvatars },
    { name: "unconfirmed_users", run: cleanupUnconfirmedUsers },
    { name: "closed_reports", run: cleanupClosedReports },
  ]) {
    try {
      await step.run(env);
    } catch (error) {
      failed.push(step.name);
      console.error(
        JSON.stringify({
          event: "daily_maintenance_step_failed",
          step: step.name,
          cause: maintenanceErrorCode(error),
        }),
      );
    }
  }
  if (failed.length)
    throw new Error(`DailyMaintenanceFailed:${failed.join(",")}`);
}
export async function weeklyBackup(env: Env) {
  try {
    await backup(env);
  } catch (error) {
    const cause = maintenanceErrorCode(error);
    console.error(JSON.stringify({ event: "backup_failed", cause }));
    // Never propagate external error messages containing credentials or signed URLs.
    throw new Error(`WeeklyBackupFailed:${cause}`);
  }
}
export function maintenanceErrorCode(error: unknown) {
  if (!(error instanceof Error)) return "UnknownError";
  if (/^BackupExportHTTP[1-5]\d{2}$/.test(error.message)) return error.message;
  if (
    [
      "AttachmentCleanupFailed",
      "ProfileAvatarCleanupFailed",
      "TaskCleanupFailed",
      "RetentionMailFailed",
      "ReportCleanupFailed",
      "BackupConfigurationMissing",
      "BackupEmptyExport",
      "BackupExportFailed",
      "BackupDownloadFailed",
      "BackupInvalidDownloadURL",
      "BackupMissingBookmark",
      "BackupExportTimeout",
    ].includes(error.message)
  )
    return error.message;
  return "UnknownError";
}
export async function cleanupMobile(env: Env, now = new Date()) {
  await env.DB.batch([
    env.DB.prepare(
      "DELETE FROM session WHERE expires_at<=? OR (email_confirmed=0 AND created_at<=?)",
    ).bind(now.getTime(), now.getTime() - CONFIRMATION_WINDOW),
    env.DB.prepare("DELETE FROM widget_keys WHERE expires_at<=?").bind(
      now.getTime(),
    ),
    env.DB.prepare(
      "DELETE FROM login_confirmation_challenges WHERE expires_at<=?",
    ).bind(now.getTime()),
    env.DB.prepare(
      "DELETE FROM push_devices WHERE session_id!='local' AND NOT EXISTS(SELECT 1 FROM session s WHERE s.id=push_devices.session_id AND s.user_id=push_devices.user_id AND s.expires_at>?)",
    ).bind(now.getTime()),
    env.DB.prepare("DELETE FROM push_deliveries WHERE updated_at<?").bind(
      new Date(now.getTime() - 30 * 86400_000).toISOString(),
    ),
  ]);
}
export async function storeBackup(
  bucket: R2Bucket,
  key: string,
  body: ReadableStream<Uint8Array>,
) {
  // Multipart keeps SQL exports bounded in memory and supports unknown-length HTTP streams.
  const size = 16 * 1024 * 1024,
    buffer = new Uint8Array(size),
    reader = body.getReader();
  let used = 0,
    total = 0,
    upload: R2MultipartUpload | undefined;
  const parts: R2UploadedPart[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      for (let offset = 0; offset < value.byteLength; ) {
        const length = Math.min(size - used, value.byteLength - offset);
        buffer.set(value.subarray(offset, offset + length), used);
        used += length;
        offset += length;
        if (used === size) {
          upload ??= await bucket.createMultipartUpload(key, {
            httpMetadata: { contentType: "application/sql" },
          });
          parts.push(await upload.uploadPart(parts.length + 1, buffer));
          used = 0;
        }
      }
    }
    if (!total) throw new Error("BackupEmptyExport");
    if (upload) {
      if (used)
        parts.push(
          await upload.uploadPart(parts.length + 1, buffer.subarray(0, used)),
        );
      await upload.complete(parts);
    } else
      await bucket.put(key, buffer.subarray(0, used), {
        httpMetadata: { contentType: "application/sql" },
      });
  } catch (error) {
    await reader
      .cancel()
      .catch(() =>
        console.warn(JSON.stringify({ event: "backup_stream_cancel_failed" })),
      );
    if (upload)
      await upload
        .abort()
        .catch(() =>
          console.warn(
            JSON.stringify({ event: "backup_multipart_abort_failed" }),
          ),
        );
    throw error;
  } finally {
    reader.releaseLock();
  }
}
async function diagnoseBackupAuthorization(env: Env, databaseEndpoint: string) {
  let phase: "token" | "database" = "token";
  let tokenHttpStatus: number | null = null;
  let tokenVerified = false;
  let tokenStatus = "unknown";
  let tokenWindowValid: boolean | null = null;
  let databaseHttpStatus: number | null = null;
  let databaseReadable: boolean | null = null;
  let diagnosticFailure: "token" | "database" | null = null;
  let tokenFailureReason: string | null = null;
  let databaseFailureReason: string | null = null;
  const headers = { Authorization: `Bearer ${env.BACKUP_API_TOKEN}` };
  try {
    const response = await fetch(
      "https://api.cloudflare.com/client/v4/user/tokens/verify",
      { headers, redirect: "manual", signal: AbortSignal.timeout(5000) },
    );
    tokenHttpStatus = response.status;
    if (response.status >= 300 && response.status < 400)
      throw new Error("BackupRedirectRejected");
    const verification: unknown = await response.json();
    if (verification && typeof verification === "object") {
      tokenVerified =
        response.ok &&
        "success" in verification &&
        verification.success === true;
      const result = "result" in verification ? verification.result : null;
      if (result && typeof result === "object" && "status" in result) {
        if (
          typeof result.status === "string" &&
          ["active", "disabled", "expired"].includes(result.status)
        )
          tokenStatus = result.status;
        const notBefore =
          "not_before" in result ? result.not_before : undefined;
        const expiresOn =
          "expires_on" in result ? result.expires_on : undefined;
        const start =
          notBefore === undefined
            ? Number.NEGATIVE_INFINITY
            : typeof notBefore === "string"
              ? Date.parse(notBefore)
              : Number.NaN;
        const end =
          expiresOn === undefined
            ? Number.POSITIVE_INFINITY
            : typeof expiresOn === "string"
              ? Date.parse(expiresOn)
              : Number.NaN;
        if (!Number.isNaN(start) && !Number.isNaN(end)) {
          const now = Date.now();
          tokenWindowValid = now >= start && now < end;
        }
      }
    }
  } catch (error) {
    // Diagnostic failures never replace the original export failure.
    diagnosticFailure = phase;
    tokenFailureReason = authorizationFailureReason(error);
  }
  // Test D1 independently: a failed verification request must not hide DB access.
  phase = "database";
  try {
    const response = await fetch(`${databaseEndpoint}?fields=uuid`, {
      headers,
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
    });
    databaseHttpStatus = response.status;
    if (response.status >= 300 && response.status < 400)
      throw new Error("BackupRedirectRejected");
    const metadata: unknown = await response.json();
    databaseReadable =
      response.ok &&
      !!metadata &&
      typeof metadata === "object" &&
      "success" in metadata &&
      metadata.success === true;
  } catch (error) {
    diagnosticFailure ??= phase;
    databaseFailureReason = authorizationFailureReason(error);
  }
  console.error(
    JSON.stringify({
      event: "backup_authorization_check",
      tokenHttpStatus,
      tokenVerified,
      tokenStatus,
      tokenWindowValid,
      databaseHttpStatus,
      databaseReadable,
      diagnosticFailure,
      tokenFailureReason,
      databaseFailureReason,
    }),
  );
}
function authorizationFailureReason(error: unknown) {
  if (!(error instanceof Error)) return "request_failed";
  if (error.name === "SyntaxError") return "invalid_response";
  if (["TimeoutError", "AbortError"].includes(error.name)) return "timeout";
  if (/too many subrequests/i.test(error.message)) return "subrequest_limit";
  if (/redirect/i.test(error.message)) return "redirect_rejected";
  return "request_failed";
}
export async function backup(env: Env) {
  if (
    !env.BACKUP_API_TOKEN ||
    !env.CLOUDFLARE_ACCOUNT_ID ||
    !env.D1_DATABASE_ID
  )
    throw new Error("BackupConfigurationMissing");
  const databaseEndpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(env.CLOUDFLARE_ACCOUNT_ID)}/d1/database/${encodeURIComponent(env.D1_DATABASE_ID)}`;
  const endpoint = `${databaseEndpoint}/export`;
  let bookmark: string | undefined;
  for (let attempt = 0; attempt < 30; attempt++) {
    const response = await fetch(endpoint, {
      signal: AbortSignal.timeout(20000),
      redirect: "manual",
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.BACKUP_API_TOKEN}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        output_format: "polling",
        ...(bookmark ? { current_bookmark: bookmark } : {}),
      }),
    });
    if (!response.ok) {
      // Keep Cloudflare's numeric error codes, never its messages, tokens or URLs.
      const rejection: unknown = await response.json().catch(() => null);
      const errors =
        rejection && typeof rejection === "object" && "errors" in rejection
          ? rejection.errors
          : undefined;
      const codes = Array.isArray(errors)
        ? errors
            .filter(
              (error) =>
                error &&
                typeof error === "object" &&
                Number.isSafeInteger(error.code) &&
                error.code > 0,
            )
            .map((error) => error.code as number)
            .slice(0, 5)
        : [];
      console.error(
        JSON.stringify({
          event: "backup_export_rejected",
          status: response.status,
          codes,
        }),
      );
      if (response.status === 401 || response.status === 403)
        await diagnoseBackupAuthorization(env, databaseEndpoint);
      throw new Error(`BackupExportHTTP${response.status}`);
    }
    const json = (await response.json()) as {
      success: boolean;
      result: {
        at_bookmark?: string;
        status?: string;
        result?: { signed_url?: string };
      };
    };
    if (!json.success || json.result.status === "error")
      throw new Error("BackupExportFailed");
    const url = json.result.result?.signed_url;
    if (json.result.status === "complete" && url) {
      if (new URL(url).protocol !== "https:")
        throw new Error("BackupInvalidDownloadURL");
      const download = await fetch(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(20000),
      });
      if (!download.ok || !download.body)
        throw new Error("BackupDownloadFailed");
      await storeBackup(
        env.BACKUPS,
        `daily/${new Date().toISOString().slice(0, 10)}.sql`,
        download.body,
      );
      const all = await env.BACKUPS.list({ prefix: "daily/" });
      const stale = all.objects
        .map((o) => o.key)
        .sort()
        .reverse()
        .slice(4);
      if (stale.length) await env.BACKUPS.delete(stale);
      console.info(JSON.stringify({ event: "backup_completed" }));
      return;
    }
    bookmark = json.result.at_bookmark;
    if (!bookmark) throw new Error("BackupMissingBookmark");
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error("BackupExportTimeout");
}
