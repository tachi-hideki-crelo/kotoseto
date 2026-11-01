import { ORPCError } from "@orpc/server";
import type { profileSaveSchema, UserProfile } from "@taskroom/shared";
import type { z } from "zod";
import type { Context } from "./context";
import { atomic, notify, rows, sql } from "./services";

// The uploaded avatar when it is ready, else the Google image. Needs the
// profilePersonJoins aliases (u, a).
export const profileImageSql =
  "CASE WHEN a.ready=1 AND a.user_id=u.id THEN '/api/profile/avatars/'||a.id ELSE u.image END";
export const profilePersonColumns = `u.id,COALESCE(p.name,u.name) AS name,u.email,
  ${profileImageSql} AS image`;
export const profilePersonJoins = `LEFT JOIN user_profiles p ON p.user_id=u.id
  LEFT JOIN profile_avatars a ON a.id=p.avatar_id`;

export async function readProfile(ctx: Context): Promise<UserProfile> {
  const profile = await sql(
    ctx,
    `SELECT p.name,p.avatar_id AS avatarId,
    COALESCE(p.version,0) AS version,u.name AS googleName,u.image AS googleImage
    FROM user u LEFT JOIN user_profiles p ON p.user_id=u.id WHERE u.id=?`,
    ctx.user.id,
  ).first<UserProfile>();
  if (!profile) throw new ORPCError("UNAUTHORIZED");
  return profile;
}

export async function saveProfile(
  ctx: Context,
  input: z.infer<typeof profileSaveSchema>,
) {
  const values: unknown[] = [ctx.user.id, input.version];
  let query =
    "COALESCE((SELECT version FROM user_profiles WHERE user_id=?),0)=?";
  if (input.avatarId) {
    query +=
      " AND EXISTS(SELECT 1 FROM profile_avatars WHERE id=? AND user_id=? AND ready=1)";
    values.push(input.avatarId, ctx.user.id);
  }
  const result = await atomic(
    ctx,
    "profile.save",
    input,
    { query, values },
    { version: input.version + 1 },
    [
      sql(
        ctx,
        `INSERT INTO user_profiles(user_id,name,avatar_id,version,updated_at) VALUES(?,?,?,?,?)
       ON CONFLICT(user_id) DO UPDATE SET name=excluded.name,avatar_id=excluded.avatar_id,
       version=excluded.version,updated_at=excluded.updated_at`,
        ctx.user.id,
        input.name,
        input.avatarId,
        input.version + 1,
        new Date().toISOString(),
      ),
    ],
  );
  const projects = await rows<{ projectId: string }>(
    ctx,
    "SELECT project_id AS projectId FROM project_members WHERE user_id=?",
    ctx.user.id,
  );
  notify(ctx, `user:${ctx.user.id}`);
  for (const project of projects) notify(ctx, project.projectId);
  return result;
}
