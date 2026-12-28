import { closureStatement, syncBilling } from "@taskroom/api/billing";
import type { Env } from "@taskroom/api/context";
import {
  billingReady,
  RevenueCatError,
  revenueCatEnvironment,
} from "@taskroom/api/revenuecat";

const MAX_BODY = 64 * 1024;
const SYNCS_AT_ONCE = 10;
// They bring no new contract, and our own cancelling can cause them: closing a
// deleted account again for each would never end.
const ENDING = ["CANCELLATION", "EXPIRATION", "BILLING_ISSUE"];

const reply = (status: number, message: string) =>
  Response.json({ message }, { status });
const object = (value: unknown) =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

async function digest(value: string) {
  return new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)),
  );
}

// Digests have one length, so the time taken says nothing about the secret.
// crypto.subtle.timingSafeEqual exists only in Workers, not in the tests.
async function authorized(header: string | null, secret: string) {
  if (header === null) return false;
  const [sent, expected] = await Promise.all([digest(header), digest(secret)]);
  let difference = 0;
  for (let i = 0; i < expected.length; i++)
    difference |= (sent[i] as number) ^ (expected[i] as number);
  return difference === 0;
}

// Null when too large. Counted while reading: a chunked body names no length.
async function readBody(request: Request) {
  const reader = request.body?.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

function parseEvent(body: string) {
  try {
    return object(object(JSON.parse(body))?.event);
  } catch {
    return null;
  }
}

/** Every user id the event names, without RevenueCat's anonymous ones. */
export function webhookUserIds(event: unknown): string[] {
  const fields = object(event);
  if (!fields) return [];
  const list = (value: unknown) => (Array.isArray(value) ? value : []);
  const ids = [
    fields.app_user_id,
    fields.original_app_user_id,
    ...list(fields.aliases),
    ...list(fields.transferred_from),
    ...list(fields.transferred_to),
  ].filter(
    (id): id is string =>
      typeof id === "string" && id !== "" && !id.startsWith("$RCAnonymousID:"),
  );
  return [...new Set(ids)];
}

// The event only says whose subscriptions changed. It may be late or repeated,
// so the state itself is always read from RevenueCat again.
async function syncUsers(
  env: Env,
  ids: string[],
  type: unknown,
  waitUntil: (promise: Promise<unknown>) => void,
) {
  const { results: known } = await env.DB.prepare(
    "SELECT id,deleted_at IS NOT NULL AS deleted FROM user WHERE id IN (SELECT value FROM json_each(?))",
  )
    .bind(JSON.stringify(ids))
    .all<{ id: string; deleted: number }>();
  // A purchase that went through after the deletion would go on charging. First,
  // so that a failure below does not lose it.
  const deleted = known.filter((user) => user.deleted);
  const now = new Date();
  const renew = !ENDING.includes(String(type));
  if (deleted.length)
    await env.DB.batch(
      deleted.map(({ id }) => closureStatement(env, id, now, { renew })),
    );
  const results = known.filter((user) => !user.deleted);
  const synced: PromiseSettledResult<unknown>[] = [];
  for (let i = 0; i < results.length; i += SYNCS_AT_ONCE)
    synced.push(
      ...(await Promise.allSettled(
        results
          .slice(i, i + SYNCS_AT_ONCE)
          .map(({ id }) =>
            syncBilling(env, id, waitUntil, { expectCustomer: true }),
          ),
      )),
    );
  const failed = synced.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
}

export async function revenueCatWebhook(
  request: Request,
  env: Env,
  waitUntil: (promise: Promise<unknown>) => void,
): Promise<Response> {
  const secret = env.REVENUECAT_WEBHOOK_SECRET;
  if (!secret || !billingReady(env)) return reply(404, "Not found");
  if (!(await authorized(request.headers.get("Authorization"), secret)))
    return reply(401, "Unauthorized");
  const body = await readBody(request);
  if (body === null) return reply(413, "Payload too large");
  const event = parseEvent(body);
  if (!event) return reply(400, "Bad request");
  const otherEnvironment =
    typeof event.environment === "string" &&
    event.environment.toLowerCase() !== revenueCatEnvironment(env);
  const ids = webhookUserIds(event);
  if (otherEnvironment || event.type === "TEST" || !ids.length)
    return reply(200, "OK");
  try {
    await syncUsers(env, ids, event.type, waitUntil);
  } catch (error) {
    // The reason only: the rest could hold a user id or a response.
    console.error(
      JSON.stringify({
        event: "revenuecat_webhook_failed",
        reason: error instanceof RevenueCatError ? error.reason : "unexpected",
      }),
    );
    // RevenueCat sends the event again.
    return reply(500, "Failed");
  }
  return reply(200, "OK");
}
