import { ORPCError } from "@orpc/server";
import {
  APPLE_BUNDLE_ID,
  appleReady,
  appleTokenAudience,
  revokeAppleToken,
  tokenKey,
} from "@taskroom/auth";
import {
  ACCOUNT_DELETION_CONFIRMATION,
  ACCOUNT_DELETION_CONFLICT,
  ACCOUNT_DELETION_OWNER_BLOCKED,
  type AccountDeletionPlan,
  type accountDeletionInput,
} from "@taskroom/shared";
import { symmetricDecrypt } from "better-auth/crypto";
import type { z } from "zod";
import { CLOSING_RETRY_MS, closeBilling, closureStatement } from "./billing";
import type { Context, Env } from "./context";
import { purchasedFrom } from "./plan";
import {
  departureStatements,
  projectDeletionStatements,
  transferStatements,
} from "./projects";
import { billingReady } from "./revenuecat";
import {
  atomic,
  notify,
  OPERATION_REUSED,
  projectHostSql,
  replayOperation,
  rows,
  sql,
} from "./services";

const DELETED_NAME = "退会したユーザー";
const conflict = () =>
  new ORPCError("CONFLICT", {
    message: ACCOUNT_DELETION_CONFLICT,
  });
// A project the user hosts and belongs to (as projectHostGuard defines it),
// for `projects p`. Binds the user ID twice.
const hostedSql = `${projectHostSql}=? AND EXISTS(SELECT 1 FROM project_members me WHERE me.project_id=p.id AND me.user_id=?)`;

function sameIds(current: string[], shown: string[]) {
  const set = new Set(shown);
  return (
    set.size === shown.length &&
    current.length === shown.length &&
    current.every((id) => set.has(id))
  );
}
function isOwner(ctx: Context) {
  const owner = ctx.env.OWNER_EMAIL?.trim().toLowerCase();
  return Boolean(owner) && ctx.user.email.trim().toLowerCase() === owner;
}
export async function prepareDeletion(
  ctx: Context,
): Promise<AccountDeletionPlan> {
  const hosted = await rows<{ projectId: string; name: string }>(
    ctx,
    `SELECT p.id AS projectId,p.name FROM projects p WHERE ${hostedSql} ORDER BY p.created_at,p.id`,
    ctx.user.id,
    ctx.user.id,
  );
  const others = await rows<{ projectId: string; id: string; name: string }>(
    ctx,
    "SELECT m.project_id AS projectId,u.id,COALESCE(pr.name,u.name) AS name FROM project_members m JOIN user u ON u.id=m.user_id LEFT JOIN user_profiles pr ON pr.user_id=u.id WHERE m.project_id IN (SELECT value FROM json_each(?)) AND m.user_id<>? ORDER BY 3,2",
    JSON.stringify(hosted.map((project) => project.projectId)),
    ctx.user.id,
  );
  const members = new Map<string, { id: string; name: string }[]>();
  for (const { projectId, id, name } of others)
    members.set(projectId, [...(members.get(projectId) ?? []), { id, name }]);
  return {
    blocked: isOwner(ctx),
    shared: hosted
      .filter((project) => members.has(project.projectId))
      .map((project) => ({
        ...project,
        members: members.get(project.projectId) ?? [],
      })),
    solo: hosted.filter((project) => !members.has(project.projectId)),
    billing: (await purchasedFrom(ctx.env, ctx.user.id)) ?? undefined,
  };
}

export type DeletionSets = {
  transfers: { projectId: string; userId: string }[];
  // Shared projects chosen for deletion, with the other members shown then.
  chosen: { projectId: string; memberIds: string[] }[];
  // Projects deleted with the account: the chosen ones plus every solo one.
  deletions: string[];
  solo: string[];
  // Every other project the user belongs to, including transferred ones.
  departures: string[];
};
// Re-checks the plan inside the batch, so a membership change between the
// pre-check and the batch changes nothing. Each set is one JSON value, so the
// bind count is constant however many projects there are.
export function deletionGuard(ctx: Context, sets: DeletionSets) {
  const id = ctx.user.id,
    transfers = JSON.stringify(sets.transfers),
    chosen = JSON.stringify(sets.chosen),
    deletions = JSON.stringify(sets.deletions),
    solo = JSON.stringify(sets.solo),
    departures = JSON.stringify(sets.departures);
  return {
    query: [
      "EXISTS(SELECT 1 FROM user WHERE id=? AND deleted_at IS NULL)",
      // Every hosted project is transferred or deleted.
      `NOT EXISTS(SELECT 1 FROM projects p WHERE ${hostedSql} AND p.id NOT IN (SELECT json_extract(value,'$.projectId') FROM json_each(?)) AND p.id NOT IN (SELECT value FROM json_each(?)))`,
      // The user still hosts every project being transferred or deleted.
      `NOT EXISTS(SELECT 1 FROM (SELECT json_extract(value,'$.projectId') AS id FROM json_each(?) UNION ALL SELECT value FROM json_each(?)) d WHERE NOT EXISTS(SELECT 1 FROM projects p WHERE p.id=d.id AND ${hostedSql}))`,
      // Nobody joined a solo project.
      "NOT EXISTS(SELECT 1 FROM project_members WHERE project_id IN (SELECT value FROM json_each(?)) AND user_id<>?)",
      // A shared project chosen for deletion still has exactly the members
      // shown, so nobody's work that the user did not see is deleted.
      "NOT EXISTS(SELECT 1 FROM json_each(?) d WHERE (SELECT COUNT(*) FROM project_members m WHERE m.project_id=json_extract(d.value,'$.projectId') AND m.user_id<>?)<>json_array_length(d.value,'$.memberIds') OR EXISTS(SELECT 1 FROM project_members m WHERE m.project_id=json_extract(d.value,'$.projectId') AND m.user_id<>? AND m.user_id NOT IN (SELECT value FROM json_each(d.value,'$.memberIds'))))",
      // Every transfer target is still another member of that project.
      "NOT EXISTS(SELECT 1 FROM json_each(?) t WHERE json_extract(t.value,'$.userId')=? OR NOT EXISTS(SELECT 1 FROM project_members m WHERE m.project_id=json_extract(t.value,'$.projectId') AND m.user_id=json_extract(t.value,'$.userId')))",
      // The user's memberships are exactly departures plus deletions.
      "NOT EXISTS(SELECT 1 FROM project_members WHERE user_id=? AND project_id NOT IN (SELECT value FROM json_each(?)) AND project_id NOT IN (SELECT value FROM json_each(?)))",
      "(SELECT COUNT(*) FROM project_members WHERE user_id=? AND project_id IN (SELECT value FROM json_each(?)))=json_array_length(?)",
    ].join(" AND "),
    values: [
      id,
      id,
      id,
      transfers,
      deletions,
      transfers,
      deletions,
      id,
      id,
      solo,
      id,
      chosen,
      id,
      id,
      transfers,
      id,
      id,
      departures,
      deletions,
      id,
      departures,
      departures,
    ] as unknown[],
  };
}

// Better Auth stores OAuth tokens with symmetricEncrypt
// (account.encryptOAuthTokens): bare hex keyed by BETTER_AUTH_SECRET, or,
// after a rotation (BETTER_AUTH_SECRETS), a "$ba$<version>$<hex>" envelope.
// Rows from before that setting are plain text and are used as they are.
export async function plainToken(
  env: Pick<Env, "BETTER_AUTH_SECRET" | "BETTER_AUTH_SECRETS">,
  token: string,
) {
  const envelope = /^\$ba\$\d+\$[0-9a-f]+$/i.test(token);
  if (!envelope && (token.length % 2 || !/^[0-9a-f]+$/i.test(token)))
    return token;
  try {
    return await symmetricDecrypt({
      key: tokenKey(env),
      data: token,
    });
  } catch {
    return token;
  }
}
// Read before the batch deletes the account rows; decrypted when revoked.
async function googleTokens(ctx: Context) {
  return (
    await rows<{ token: string | null }>(
      ctx,
      "SELECT COALESCE(refresh_token,access_token) AS token FROM account WHERE user_id=? AND provider_id='google'",
      ctx.user.id,
    )
  ).flatMap(({ token }) => (token ? [token] : []));
}
// Best effort: a failure is logged without the token or the provider's reply.
async function revokeGoogle(env: Env, tokens: string[]) {
  // In parallel, so each token's timeout does not add to the response time.
  await Promise.all(tokens.map((token) => revokeToken(env, token)));
}
async function revokeToken(env: Env, token: string) {
  try {
    const response = await fetch("https://oauth2.googleapis.com/revoke", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        token: await plainToken(env, token),
      }).toString(),
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error("RevokeRejected");
  } catch {
    console.warn(
      JSON.stringify({ event: "token_revoke_failed", provider: "google" }),
    );
  }
}

export type AppleRow = {
  refresh_token: string | null;
  access_token: string | null;
  id_token: string | null;
};
// Read before the batch deletes the account rows; decrypted when revoked.
async function appleTokens(ctx: Context) {
  return rows<AppleRow>(
    ctx,
    "SELECT refresh_token,access_token,id_token FROM account WHERE user_id=? AND provider_id='apple'",
    ctx.user.id,
  );
}
// True while none of the user's Apple account rows holds a token other than
// the ones read, so the tokens revoked after the deletion are the ones it
// deleted (stored tokens are encrypted with a fresh IV, so a re-stored token
// also differs).
export const appleTokenGuard = {
  query:
    "NOT EXISTS(SELECT 1 FROM account WHERE user_id=? AND provider_id='apple' AND coalesce(refresh_token,access_token,'') NOT IN (SELECT value FROM json_each(?)))",
  values: (userId: string, read: AppleRow[]) => [
    userId,
    JSON.stringify(
      read.map((row) => row.refresh_token ?? row.access_token ?? ""),
    ),
  ],
};
// revokeApple tries at most this many client IDs per token (the `aud`, the
// Services ID, the bundle ID), one fetch each.
const APPLE_REVOKE_ATTEMPTS = 3;
// Best effort, like Google. A token must be revoked with the client ID that
// obtained it: the `aud` of the stored ID token (the bundle ID for iOS, the
// Services ID for Web/Android). The stored ID token can be from a later sign-in
// than the refresh token (a Web sign-in, then an iOS one whose code exchange
// failed), so a refusal moves on to the next client ID: the `aud`, then the
// Services ID and the bundle ID, all within the same 5-second limit.
async function revokeApple(env: Env, accounts: AppleRow[]) {
  await Promise.all(
    accounts.map(async (account) => {
      const token = account.refresh_token ?? account.access_token;
      if (!token) return;
      if (!appleReady(env)) {
        console.warn(
          JSON.stringify({ event: "token_revoke_skipped", provider: "apple" }),
        );
        return;
      }
      try {
        const idToken = account.id_token
          ? await plainToken(env, account.id_token)
          : null;
        const clientIds = new Set([
          appleTokenAudience(idToken) ?? env.APPLE_SERVICE_ID,
          env.APPLE_SERVICE_ID,
          APPLE_BUNDLE_ID,
        ]);
        const revoke = {
          token: await plainToken(env, token),
          hint: account.refresh_token
            ? ("refresh_token" as const)
            : ("access_token" as const),
          signal: AbortSignal.timeout(5000),
        };
        for (const clientId of [...clientIds].slice(0, APPLE_REVOKE_ATTEMPTS)) {
          try {
            await revokeAppleToken(env, { ...revoke, clientId });
            return;
          } catch {}
        }
        throw new Error("every client ID was refused");
      } catch {
        console.warn(
          JSON.stringify({ event: "token_revoke_failed", provider: "apple" }),
        );
      }
    }),
  );
}

export type ProviderTokens = { google: string[]; apple: AppleRow[] };
// The Google and Apple tokens of many users in one query, by user ID, for the
// unconfirmed-account cleanup. Read before the delete (the account rows
// cascade), revoked with revokeProviderTokens only for the users it deleted.
export async function providerTokensByUser(env: Env, userIds: string[]) {
  const found = (
    await env.DB.prepare(
      "SELECT user_id,provider_id,refresh_token,access_token,id_token FROM account WHERE user_id IN (SELECT value FROM json_each(?)) AND provider_id IN ('google','apple')",
    )
      .bind(JSON.stringify(userIds))
      .all<AppleRow & { user_id: string; provider_id: string }>()
  ).results;
  const byUser = new Map<string, ProviderTokens>();
  for (const { user_id, provider_id, ...row } of found) {
    const tokens = byUser.get(user_id) ?? { google: [], apple: [] };
    byUser.set(user_id, tokens);
    if (provider_id === "apple") tokens.apple.push(row);
    else {
      // Like googleTokens.
      const token = row.refresh_token ?? row.access_token;
      if (token) tokens.google.push(token);
    }
  }
  return byUser;
}
// The most fetches revokeProviderTokens can make for these tokens: one per
// Google token, and per Apple token one per client ID it may try (none when
// Apple is not configured, since the revoke is then skipped).
export function revokeFetchCost(env: Env, tokens: ProviderTokens) {
  const apple = appleReady(env)
    ? tokens.apple.filter((row) => row.refresh_token ?? row.access_token)
        .length * APPLE_REVOKE_ATTEMPTS
    : 0;
  return tokens.google.length + apple;
}
// Best effort and in parallel, each with its own 5-second limit; never throws.
export async function revokeProviderTokens(env: Env, tokens: ProviderTokens) {
  await Promise.all([
    revokeGoogle(env, tokens.google),
    revokeApple(env, tokens.apple),
  ]);
}

// Rows deleted by their user_id column, in this order (user_profiles refers to
// profile_avatars, so it goes first). tests/account-deletion-schema.test.ts
// checks every table that references user against this list.
export const PERSONAL_TABLES = [
  "user_profiles",
  "profile_avatars",
  "personal_notes",
  "task_drafts",
  "user_guides",
  "page_layouts",
  "mobile_page_layouts",
  "widget_slots",
  "widget_keys",
  "notifications",
  "push_devices",
  "friends",
  "google_calendar_events",
  "google_calendar_connections",
  "storage_limits",
  "subscriptions",
  "workspace_members",
  "session",
  "account",
] as const;

// Removes what belongs to the person and anonymizes the user row, which stays
// because messages, tasks and attachments in other projects refer to it.
// Completion preferences and chat read states go with project_members, and
// login confirmation challenges with session, through ON DELETE CASCADE.
function personalDataStatements(ctx: Context, operationId: string, now: Date) {
  const id = ctx.user.id;
  return [
    sql(
      ctx,
      "INSERT INTO file_deletions(object_key,created_at,size) SELECT object_key,?,size FROM profile_avatars WHERE user_id=? ON CONFLICT(object_key) DO NOTHING",
      now.toISOString(),
      id,
    ),
    ...PERSONAL_TABLES.map((table) =>
      sql(ctx, `DELETE FROM ${table} WHERE user_id=?`, id),
    ),
    // Both sides of a block go; the user row stays, so no cascade fires.
    sql(
      ctx,
      "DELETE FROM user_blocks WHERE blocker_id=? OR blocked_id=?",
      id,
      id,
    ),
    // The user row is kept, so ON DELETE SET NULL never fires for these.
    sql(
      ctx,
      "UPDATE friends SET contact_user_id=NULL WHERE contact_user_id=?",
      id,
    ),
    sql(
      ctx,
      "UPDATE invitations SET inviter_name=? WHERE inviter_id=?",
      DELETED_NAME,
      id,
    ),
    // Better Auth keeps password reset rows as identifier
    // 'reset-password:<token>' with value = user ID.
    sql(
      ctx,
      "DELETE FROM verification WHERE lower(identifier)=? OR (identifier LIKE 'reset-password:%' AND value=?)",
      ctx.user.email.trim().toLowerCase(),
      id,
    ),
    // Earlier results may hold names; this operation's row stays for replay.
    sql(
      ctx,
      "DELETE FROM operations WHERE user_id=? AND id<>?",
      id,
      operationId,
    ),
    sql(
      ctx,
      "UPDATE user SET name=?,email=?,image=NULL,email_verified=0,deleted_at=?,updated_at=? WHERE id=?",
      DELETED_NAME,
      `deleted-${id}@deleted.invalid`,
      now.getTime(),
      now.getTime(),
      id,
    ),
  ];
}

export async function deleteAccount(
  ctx: Context,
  input: z.infer<typeof accountDeletionInput>,
) {
  const prior = await replayOperation<{ deleted: true }>(
    ctx,
    "account.delete",
    input,
  );
  if (prior) return prior;
  if (isOwner(ctx))
    throw new ORPCError("FORBIDDEN", {
      message: ACCOUNT_DELETION_OWNER_BLOCKED,
    });
  if (input.confirmation.trim() !== ACCOUNT_DELETION_CONFIRMATION)
    throw new ORPCError("BAD_REQUEST", {
      message: `確認のため「${ACCOUNT_DELETION_CONFIRMATION}」と入力してください`,
    });
  const plan = await prepareDeletion(ctx);
  // Exactly one decision per shared project, a transfer only to another
  // current member, and a deletion only with the members that were shown.
  const shared = new Map(plan.shared.map((p) => [p.projectId, p.members]));
  const decided = new Set<string>();
  for (const decision of input.decisions) {
    const members = shared.get(decision.projectId);
    if (
      !members ||
      decided.has(decision.projectId) ||
      (decision.action === "transfer" &&
        !members.some((m) => m.id === decision.userId)) ||
      (decision.action === "delete" &&
        !sameIds(
          members.map((m) => m.id),
          decision.memberIds,
        ))
    )
      throw conflict();
    decided.add(decision.projectId);
  }
  if (decided.size !== shared.size) throw conflict();
  const transfers = input.decisions.flatMap((decision) =>
    decision.action === "transfer"
      ? [{ projectId: decision.projectId, userId: decision.userId }]
      : [],
  );
  const solo = plan.solo.map((project) => project.projectId);
  const chosenSets = input.decisions.flatMap((decision) =>
    decision.action === "delete"
      ? [{ projectId: decision.projectId, memberIds: decision.memberIds }]
      : [],
  );
  const chosen = chosenSets.map((set) => set.projectId);
  const deletions = [...chosen, ...solo];
  const deleted = new Set(deletions);
  const departures = (
    await rows<{ projectId: string }>(
      ctx,
      "SELECT project_id AS projectId FROM project_members WHERE user_id=?",
      ctx.user.id,
    )
  )
    .map((row) => row.projectId)
    .filter((projectId) => !deleted.has(projectId));
  const guard = deletionGuard(ctx, {
    transfers,
    chosen: chosenSets,
    deletions,
    solo,
    departures,
  });
  // Checked once before the batch so a stale plan fails early; the batch
  // checks the same guard again.
  if (
    !(await sql(ctx, `SELECT 1 WHERE ${guard.query}`, ...guard.values).first())
  )
    throw conflict();
  // Read outside the batch, so they may be slightly stale by the time it runs:
  // the guard inside the batch keeps the data consistent, and these only pick
  // who gets a live refresh and which Google grants are revoked afterwards.
  // Solo projects have nobody else to tell.
  const shown = [...chosen, ...departures];
  const recipients = await rows<{ userId: string }>(
    ctx,
    "SELECT DISTINCT user_id AS userId FROM project_members WHERE project_id IN (SELECT value FROM json_each(?)) AND user_id<>?",
    JSON.stringify(shown),
    ctx.user.id,
  );
  // The batch deletes this record, so without the settings of RevenueCat nobody
  // would find the buyer again once they are back.
  const bought = !!(await sql(
    ctx,
    "SELECT 1 FROM subscriptions WHERE user_id=? AND source='revenuecat'",
    ctx.user.id,
  ).first());
  const now = new Date();
  const statements = () => [
    // Each transfer has its own event_key (host:<operationId>:<projectId>).
    ...transfers.flatMap((transfer) =>
      transferStatements(
        ctx,
        transfer.projectId,
        transfer.userId,
        `${input.operationId}:${transfer.projectId}`,
        DELETED_NAME,
      ),
    ),
    ...projectDeletionStatements(ctx, deletions, now.toISOString()),
    ...departureStatements(ctx, departures, ctx.user.id),
    // Runs before the user row loses its email. No invitation the user
    // accepted or that is addressed to them keeps the address, and an
    // unused one (also in projects they never joined) is revoked.
    sql(
      ctx,
      "UPDATE invitations SET email=?,revoked=CASE WHEN accepted_by IS NULL THEN 1 ELSE revoked END WHERE accepted_by=? OR lower(email)=(SELECT lower(email) FROM user WHERE id=?)",
      `deleted-${ctx.user.id}@deleted.invalid`,
      ctx.user.id,
      ctx.user.id,
    ),
    ...personalDataStatements(ctx, input.operationId, now),
    // For everyone, as a purchase just made may have no row yet. Due after the
    // try below has ended, so that the Cron does not run beside it.
    ...(billingReady(ctx.env) || bought
      ? [
          closureStatement(ctx.env, ctx.user.id, now, {
            delayMs: CLOSING_RETRY_MS,
            known: bought,
          }),
        ]
      : []),
  ];
  let result: { deleted: true } | undefined;
  let tokens: string[] = [];
  let appleAccounts: AppleRow[] = [];
  // The batch deletes the account rows, so the tokens are read first. A
  // concurrent native-token call may store a new Apple refresh token in
  // between; the guard then fails the batch, and it is retried once with the
  // tokens read again, so the token revoked afterwards is the one deleted.
  // A changed plan (members, hosts) also fails the guard; its retry fails the
  // same way and returns the usual conflict.
  for (let attempt = 0; !result; attempt++) {
    [tokens, appleAccounts] = await Promise.all([
      googleTokens(ctx),
      appleTokens(ctx),
    ]);
    try {
      result = await atomic(
        ctx,
        "account.delete",
        input,
        {
          query: `${guard.query} AND ${appleTokenGuard.query}`,
          values: [
            ...guard.values,
            ...appleTokenGuard.values(ctx.user.id, appleAccounts),
          ],
        },
        { deleted: true as const },
        statements(),
      );
    } catch (error) {
      if (
        error instanceof ORPCError &&
        error.code === "CONFLICT" &&
        error.message !== OPERATION_REUSED
      ) {
        if (attempt === 0) continue;
        throw conflict();
      }
      throw error;
    }
  }
  // Not awaited: the person need not wait for RevenueCat, and the Cron goes on
  // with whatever is left.
  ctx.waitUntil(
    closeBilling(ctx.env, ctx.user.id).catch(() => {
      console.warn(
        JSON.stringify({
          event: "billing_closure_failed",
          reason: "unexpected",
        }),
      );
    }),
  );
  // Only after the deletion committed, so a failed batch leaves Google and Apple
  // access in place together with the account. Awaited so the result is deterministic.
  await revokeProviderTokens(ctx.env, { google: tokens, apple: appleAccounts });
  notify(ctx, `user:${ctx.user.id}`);
  for (const projectId of shown) notify(ctx, projectId);
  for (const { userId } of recipients) notify(ctx, `user:${userId}`);
  console.warn(JSON.stringify({ event: "account_deleted" }));
  return result;
}
