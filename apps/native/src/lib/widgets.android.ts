import { requireOptionalNativeModule } from "expo";
import { API_ORIGIN, authClient } from "./auth";
import { createWidgetSession } from "./widget-session";
import {
  emptyWidgetPayload,
  type WidgetRead,
  widgetPayload,
  widgetSessionMs,
} from "./widgets-data";

interface GlanceModule {
  setSnapshot(json: string): Promise<void>;
  requestPinWidget(slot: number): Promise<boolean>;
  setSession(json: string): Promise<void>;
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
    if (userId) {
      const cookie = await authClient.getCookie();
      await native.setSession(
        JSON.stringify({
          userId,
          cookie,
          origin: API_ORIGIN,
          expiresAt: Date.now() + widgetSessionMs,
        }),
      );
    }
    await native.setSnapshot(JSON.stringify(widgetPayload(data)));
  });
}

export async function clearWidgets() {
  await ordered(async () => {
    if (!native) return;
    await native.setSession("");
    await native.setSnapshot(JSON.stringify(emptyWidgetPayload()));
  });
}

export async function requestAddWidget(slot: number): Promise<boolean> {
  if (!Number.isInteger(slot) || slot < 1 || slot > 4)
    throw new Error("表示枠は1〜4を選択してください");
  await pending;
  return native ? native.requestPinWidget(slot) : false;
}

const session = createWidgetSession(publishWidgets, clearWidgets);
export const publishUserWidgets = session.publish;
export const clearUserWidgets = session.clear;
export const reconcileUserWidgets = session.reconcile;
