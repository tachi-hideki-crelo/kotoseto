import {
  MAX_FILE_SIZE,
  UNUSED_ATTACHMENT_RETENTION_MS,
} from "@taskroom/shared";
import type { Context, Env } from "./context";
import { sql } from "./services";

export const DEFAULT_STORAGE_LIMIT_BYTES = 1073741824;
const DEFAULT_TOTAL_LIMIT_BYTES = 107374182400;

export function storageTotalLimit(
  env: Pick<Env, "STORAGE_TOTAL_LIMIT_BYTES">,
): number {
  const raw = env.STORAGE_TOTAL_LIMIT_BYTES;
  if (!raw || !/^\d+$/.test(raw.trim())) return DEFAULT_TOTAL_LIMIT_BYTES;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0
    ? value
    : DEFAULT_TOTAL_LIMIT_BYTES;
}

/**
 * Bytes of attachments in projects hosted by `host` (an SQL expression for the
 * host's user id, e.g. "?" or a subquery) that are still linked or were
 * uploaded after the cutoff. The fragment adds exactly one placeholder of its
 * own, after any in `host`: the cutoff (see hostUsageCutoff). Unlinked
 * attachments stop counting toward the host as soon as they pass the cutoff,
 * before the daily cleanup removes them.
 */
export function hostUsageSql(host: string): string {
  return `(SELECT COALESCE(SUM(a.size),0) FROM attachments a JOIN projects p ON p.id=a.project_id WHERE p.host_id=${host} AND (EXISTS(SELECT 1 FROM attachment_links l WHERE l.attachment_id=a.id) OR a.created_at>?))`;
}
/** Value for hostUsageSql's second placeholder. */
export function hostUsageCutoff(now = new Date()): string {
  return new Date(now.getTime() - UNUSED_ATTACHMENT_RETENTION_MS).toISOString();
}
/** The limit of `host` (an SQL expression), defaulting to 1GiB with no row. */
export function hostLimitSql(host: string): string {
  return `COALESCE((SELECT bytes FROM storage_limits WHERE user_id=${host}),${DEFAULT_STORAGE_LIMIT_BYTES})`;
}
/**
 * Bytes used across the whole service (attachments and avatars), counting
 * every row until the daily cleanup deletes it. Objects queued in
 * file_deletions (for example after a project is deleted) still sit in R2, so
 * their recorded size keeps counting until the deletion job removes them; a
 * queued key whose attachment row still exists is counted once, there. A
 * queued row with no recorded size (0: written before 0024, or by an older
 * Worker before the deploy) counts as MAX_FILE_SIZE, since files are never
 * empty.
 */
export const totalUsageSql = `((SELECT COALESCE(SUM(size),0) FROM attachments)+(SELECT COALESCE(SUM(size),0) FROM profile_avatars)+(SELECT COALESCE(SUM(CASE WHEN d.size>0 THEN d.size ELSE ${MAX_FILE_SIZE} END),0) FROM file_deletions d WHERE NOT EXISTS(SELECT 1 FROM attachments a WHERE a.object_key=d.object_key)))`;

export async function storageUsage(
  ctx: Context,
): Promise<{ usedBytes: number; limitBytes: number }> {
  const row = await sql(
    ctx,
    `SELECT ${hostUsageSql("?")} AS usedBytes, ${hostLimitSql("?")} AS limitBytes`,
    ctx.user.id,
    hostUsageCutoff(),
    ctx.user.id,
  ).first<{ usedBytes: number; limitBytes: number }>();
  return {
    usedBytes: Number(row?.usedBytes ?? 0),
    limitBytes: Number(row?.limitBytes ?? DEFAULT_STORAGE_LIMIT_BYTES),
  };
}

export type UploadBlock = {
  reason: "no_host" | "host_limit" | "total_limit";
  isHost: boolean;
  limitBytes: number;
};

/** Explains why an upload reservation failed; null when no limit applies. */
export async function uploadBlock(
  ctx: Context,
  projectId: string,
  size: number,
): Promise<UploadBlock | null> {
  const project = await sql(
    ctx,
    "SELECT host_id AS hostId FROM projects WHERE id=?",
    projectId,
  ).first<{ hostId: string | null }>();
  if (!project) return null;
  if (!project.hostId)
    return { reason: "no_host", isHost: false, limitBytes: 0 };
  const isHost = project.hostId === ctx.user.id;
  const usage = await sql(
    ctx,
    `SELECT ${hostUsageSql("?")} AS hostUsed, ${hostLimitSql("?")} AS hostLimit, ${totalUsageSql} AS totalUsed`,
    project.hostId,
    hostUsageCutoff(),
    project.hostId,
  ).first<{ hostUsed: number; hostLimit: number; totalUsed: number }>();
  const hostLimit = Number(usage?.hostLimit ?? DEFAULT_STORAGE_LIMIT_BYTES);
  if (Number(usage?.hostUsed ?? 0) + size > hostLimit)
    return { reason: "host_limit", isHost, limitBytes: hostLimit };
  const total = storageTotalLimit(ctx.env);
  if (Number(usage?.totalUsed ?? 0) + size > total)
    return { reason: "total_limit", isHost, limitBytes: total };
  return null;
}
