import Constants from "expo-constants";
import * as Crypto from "expo-crypto";
import * as Notifications from "expo-notifications";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import { api } from "./api";

const installationKey = "kotoseto.push.installation";
const enabledKey = "kotoseto.push.enabled";
let syncInFlight: Promise<void> | null = null;
let operationQueue: Promise<void> = Promise.resolve();
let registrationEpoch = 0;

async function bounded<T>(operation: Promise<T>): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      operation,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () => reject(new Error("通知サービスへの接続がタイムアウトしました")),
          10_000,
        );
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

function enqueue<T>(operation: () => Promise<T>): Promise<T> {
  const result = operationQueue.then(operation, operation);
  operationQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: false,
    shouldSetBadge: false,
  }),
});

async function installationId() {
  let id = await SecureStore.getItemAsync(installationKey);
  if (!id) {
    id = Crypto.randomUUID();
    await SecureStore.setItemAsync(installationKey, id);
  }
  return id;
}

function projectId() {
  return (
    Constants.easConfig?.projectId ??
    (Constants.expoConfig?.extra?.eas?.projectId as string | undefined)
  );
}

async function register(epoch: number) {
  if (epoch !== registrationEpoch) return false;
  const id = projectId();
  if (!id) throw new Error("プッシュ通知のアプリ設定が未完了です");
  await ensureAndroidChannel();
  const permissions = await Notifications.getPermissionsAsync();
  if (epoch !== registrationEpoch) return false;
  if (!permissions.granted)
    throw new Error("端末の通知設定でコトセトを許可してください");
  const token = (
    await bounded(Notifications.getExpoPushTokenAsync({ projectId: id }))
  ).data;
  if (epoch !== registrationEpoch) return false;
  const deviceId = await installationId();
  if (epoch !== registrationEpoch) {
    await SecureStore.deleteItemAsync(installationKey);
    return false;
  }
  await bounded(
    api.push.register({
      installationId: deviceId,
      token,
      platform: Platform.OS === "ios" ? "ios" : "android",
    }),
  );
  return epoch === registrationEpoch;
}

async function ensureAndroidChannel() {
  if (Platform.OS !== "android") return;
  await Notifications.setNotificationChannelAsync("updates", {
    name: "タスクとメンション",
    importance: Notifications.AndroidImportance.DEFAULT,
  });
}

export async function enablePush(userId: string) {
  const epoch = registrationEpoch;
  return enqueue(async () => {
    if (epoch !== registrationEpoch) return;
    // Android 13 requires a channel before asking for notification permission.
    await ensureAndroidChannel();
    const current = await Notifications.getPermissionsAsync();
    if (!current.granted) {
      const requested = await Notifications.requestPermissionsAsync();
      if (!requested.granted) throw new Error("通知の許可が必要です");
    }
    if (await register(epoch))
      await SecureStore.setItemAsync(enabledKey, userId);
  });
}

export async function isPushEnabled(userId: string) {
  return (await SecureStore.getItemAsync(enabledKey)) === userId;
}

export async function syncPush(userId: string) {
  if (syncInFlight) return syncInFlight;
  const epoch = registrationEpoch;
  const current = enqueue(async () => {
    if (epoch !== registrationEpoch || !(await isPushEnabled(userId))) return;
    const permissions = await Notifications.getPermissionsAsync();
    if (epoch !== registrationEpoch) return;
    if (!permissions.granted) {
      await unregister(false);
      return;
    }
    await register(epoch);
  }).finally(() => {
    if (syncInFlight === current) syncInFlight = null;
  });
  syncInFlight = current;
  return syncInFlight;
}

async function unregister(clearOnFailure: boolean) {
  const id = await SecureStore.getItemAsync(installationKey);
  let unregistered = false;
  try {
    if (id) await api.push.unregister({ installationId: id });
    unregistered = true;
  } finally {
    if (clearOnFailure || unregistered)
      await SecureStore.deleteItemAsync(enabledKey);
    if (clearOnFailure) await SecureStore.deleteItemAsync(installationKey);
  }
}

export async function disablePush(clearOnFailure = false) {
  if (clearOnFailure) {
    // Logout must not wait for an Expo token request or the network. Revoking
    // the session also makes any old server registration ineligible for sends.
    registrationEpoch++;
    const id = await SecureStore.getItemAsync(installationKey);
    await SecureStore.deleteItemAsync(enabledKey);
    await SecureStore.deleteItemAsync(installationKey);
    if (id)
      void enqueue(() =>
        bounded(api.push.unregister({ installationId: id })),
      ).catch(() => undefined);
    return;
  }
  return enqueue(() => unregister(clearOnFailure));
}
