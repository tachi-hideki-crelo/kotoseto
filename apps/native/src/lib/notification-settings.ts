import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import { Linking, Platform } from "react-native";

// Asks for the OS permission when the system can still show its dialog.
// Returns whether notifications are allowed afterwards.
export async function requestPushPermission(): Promise<boolean> {
  const current = await Notifications.getPermissionsAsync();
  if (current.granted) return true;
  if (!current.canAskAgain) return false;
  return (await Notifications.requestPermissionsAsync()).granted;
}

export async function pushPermissionGranted(): Promise<boolean> {
  return (await Notifications.getPermissionsAsync()).granted;
}

// Opens this app's notification page in the phone's settings. Android goes
// straight to the notification switches; iOS opens the app's settings page,
// whose first item is 通知. Falls back to the app's settings page.
export async function openNotificationSettings(): Promise<void> {
  const androidPackage = Constants.expoConfig?.android?.package;
  if (Platform.OS === "android" && androidPackage) {
    try {
      await Linking.sendIntent("android.settings.APP_NOTIFICATION_SETTINGS", [
        {
          key: "android.provider.extra.APP_PACKAGE",
          value: androidPackage,
        },
      ]);
      return;
    } catch {
      // Some devices have no such screen; the app's settings page has the switch too.
    }
  }
  await Linking.openSettings();
}
