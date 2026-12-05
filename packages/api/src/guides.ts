import type { GuideName, LayoutPlatform } from "@taskroom/shared";
import type { Context } from "./context";
import { sql } from "./services";

/**
 * Whether the person has closed each first-run guide on this platform.
 * Undefined when the user_guides table does not exist yet (the Worker went
 * live before migration 0028): clients then show no guide, and the snapshot
 * still loads.
 */
export async function readGuides(
  ctx: Context,
  platform: LayoutPlatform,
): Promise<{ welcome: boolean } | undefined> {
  try {
    const row = await sql(
      ctx,
      "SELECT 1 AS seen FROM user_guides WHERE user_id=? AND platform=? AND guide='welcome'",
      ctx.user.id,
      platform,
    ).first<{ seen: number }>();
    return { welcome: Boolean(row) };
  } catch (error) {
    if (missingTable(error)) return undefined;
    throw error;
  }
}

// D1 may report the SQLite message itself or wrap it as the error's cause.
function missingTable(error: unknown): boolean {
  for (let cause = error; cause; cause = (cause as Error).cause)
    if (String(cause).includes("no such table: user_guides")) return true;
  return false;
}

/** Records that the person closed a guide; repeating it changes nothing. */
export async function dismissGuide(
  ctx: Context,
  input: { guide: GuideName; platform: LayoutPlatform },
): Promise<{ ok: true }> {
  await sql(
    ctx,
    "INSERT OR IGNORE INTO user_guides(user_id,platform,guide,seen_at) VALUES(?,?,?,?)",
    ctx.user.id,
    input.platform,
    input.guide,
    new Date().toISOString(),
  ).run();
  return { ok: true };
}
