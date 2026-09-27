import { requireOptionalNativeModule } from "expo";
import { createWidgetSession } from "./widget-session";
import {
  emptyWidgetPayload,
  type WidgetRead,
  widgetPayload,
} from "./widgets-data";

interface GlanceModule {
  setSnapshot(json: string): Promise<void>;
}
const native = requireOptionalNativeModule<GlanceModule>("KotosetoGlance");
let pending: Promise<void> = Promise.resolve();
function ordered(json: string) {
  if (!native) return Promise.resolve();
  const next = pending.then(() => native.setSnapshot(json));
  pending = next.catch(() => undefined);
  return next;
}

export async function publishWidgets(data: WidgetRead) {
  await ordered(JSON.stringify(widgetPayload(data)));
}

export async function clearWidgets() {
  await ordered(JSON.stringify(emptyWidgetPayload()));
}

const session = createWidgetSession(publishWidgets, clearWidgets);
export const publishUserWidgets = session.publish;
export const clearUserWidgets = session.clear;
export const reconcileUserWidgets = session.reconcile;
