import { contactFormUrl } from "@taskroom/shared";
import { Linking, Platform } from "react-native";
import { installedAppVersion } from "./app-updates";

// Only the platform and versions go into the form; nothing names the person.
export function contactEnvironment(
  os: string,
  osVersion: string | number,
  appVersion: string | null,
) {
  const name = os === "ios" ? "iOS" : os === "android" ? "Android" : os;
  return `${name} ${osVersion} / アプリ ${appVersion ?? "不明"}`;
}

// Opens the owner's Google Form in the device browser, like the terms links.
export async function openContactForm() {
  const appVersion = await installedAppVersion()
    .then((value) => value.version)
    .catch(() => null);
  const url = contactFormUrl(
    contactEnvironment(Platform.OS, Platform.Version, appVersion),
  );
  await Linking.openURL(url).catch(() => {});
}
