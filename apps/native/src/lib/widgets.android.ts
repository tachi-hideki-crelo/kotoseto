import { requireOptionalNativeModule } from "expo";
import * as Crypto from "expo-crypto";
import * as SecureStore from "expo-secure-store";
import { api } from "./api";
import { API_ORIGIN } from "./auth";
import { createWidgetSession } from "./widget-session";
import {
  emptyWidgetPayload,
  type WidgetRead,
  widgetPayload,
} from "./widgets-data";

interface GlanceModule {
  setSnapshot(json: string): Promise<void>;
  requestPinWidget(slot: number): Promise<boolean>;
  setSession(json: string): Promise<void>;
  // Whose key the device has and since when, or null. Never the key itself.
  sessionStatus(): Promise<string | null>;
  // Whether a placed widget has a key. If so, it also starts a refresh in the
  // background; if the server refuses the key, that clears the widgets.
  checkSession(): Promise<boolean>;
}
const native = requireOptionalNativeModule<GlanceModule>("KotosetoGlance");
let pending: Promise<void> = Promise.resolve();
function ordered(operation: () => Promise<void>) {
  if (!native) return Promise.resolve();
  const next = pending.then(operation);
  pending = next.catch(() => undefined);
  return next;
}

export async function publishWidgets(data: WidgetRead, userId?: string) {
  await ordered(async () => {
    if (!native) return;
    // Notes whose content it is. The key follows in renewWidgetKey.
    if (userId)
      await native.setSession(JSON.stringify({ userId, origin: API_ORIGIN }));
    await native.setSnapshot(JSON.stringify(widgetPayload(data)));
  });
}

// Goes up whenever the widgets are cleared, so a key asked for before that is
// not stored afterwards.
let clears = 0;
export async function clearWidgets() {
  clears += 1;
  await ordered(async () => {
    if (!native) return;
    await native.setSession("");
    await native.setSnapshot(JSON.stringify(emptyWidgetPayload()));
  });
}

// Every sync would be too often; each renewal starts the key's 90 days again.
const keyRenewalMs = 24 * 3600_000;
// The server keeps one key per id and ends the previous one as it issues the
// next. Two ids taken in turn keep the device's key working until the new one
// is stored, also when the answer is lost on its way.
const installationKeys = [
  "kotoseto.widget.installation",
  "kotoseto.widget.installation.other",
];
async function spareInstallationId(used?: string): Promise<string> {
  for (const name of installationKeys) {
    const saved = await SecureStore.getItemAsync(name);
    if (saved && saved !== used) return saved;
    if (saved) continue;
    const created = Crypto.randomUUID();
    await SecureStore.setItemAsync(name, created);
    return created;
  }
  throw new Error("No spare installation id");
}

// Gives the widget the key it refreshes itself with. Never rejects: without one
// the content stays and only ages, and the next sync tries again. One at a
// time, or the key stored last might not be the one the server kept.
let renewal: Promise<void> = Promise.resolve();
export function renewWidgetKey(userId: string, loginId: string) {
  // Counted when asked for, not when its turn comes: signing out while it waits
  // ends it too.
  const clearsBefore = clears;
  renewal = renewal
    .then(() => renewKey(userId, loginId, clearsBefore))
    // Whatever happened, the next one still gets its turn.
    .catch(() => undefined);
  return renewal;
}
const keyTimeoutMs = 30_000;
async function renewKey(userId: string, loginId: string, clearsBefore: number) {
  if (!native || clears !== clearsBefore) return;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), keyTimeoutMs);
  try {
    const status = JSON.parse((await native.sessionStatus()) ?? "null") as {
      userId: string;
      loginId: string;
      issuedAt: number;
      installationId: string;
    } | null;
    const age = Date.now() - (status?.issuedAt ?? 0);
    // A new login takes the key over, so that signing out of it ends the key.
    if (
      status?.userId === userId &&
      status.loginId === loginId &&
      age >= 0 &&
      age < keyRenewalMs
    )
      return;
    const input = {
      installationId: await spareInstallationId(status?.installationId),
      platform: "android" as const,
    };
    if (clears !== clearsBefore) return;
    const issued = await api.widgets.issueKey(input, {
      signal: controller.signal,
    });
    await ordered(async () => {
      // Signing out has ended this key on the server. Another user's key, asked
      // for with a login that came later, is replaced by their own renewal.
      if (clears !== clearsBefore || issued.userId !== userId) return;
      // Also gives up the previous key, now that it has been replaced.
      await native.setSession(
        JSON.stringify({
          userId,
          loginId,
          installationId: input.installationId,
          origin: API_ORIGIN,
          key: issued.key,
          issuedAt: Date.now(),
          expiresAt: issued.expiresAt,
        }),
      );
    });
  } catch {
    // Offline, a server error or a device without a working key store.
  } finally {
    clearTimeout(timeout);
  }
}

export async function requestAddWidget(slot: number): Promise<boolean> {
  if (!Number.isInteger(slot) || slot < 1 || slot > 4)
    throw new Error("表示枠は1〜4を選択してください");
  await pending;
  return native ? native.requestPinWidget(slot) : false;
}

const session = createWidgetSession(
  publishWidgets,
  clearWidgets,
  async () => (await native?.checkSession()) ?? false,
);
export const publishUserWidgets = session.publish;
export const clearUserWidgets = session.clear;
export const loseUserWidgetsLogin = session.loseLogin;
export const reconcileUserWidgets = session.reconcile;
