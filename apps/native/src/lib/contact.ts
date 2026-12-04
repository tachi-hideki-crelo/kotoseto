import { contactFormUrl } from "@taskroom/shared";
import { Linking, Platform } from "react-native";
import { installedAppVersion } from "./app-updates";

// Only the platform and versions go into the form; nothing names the person.
export function contactEnvironment(
  os: string,
  osVersion: string,
  appVersion: string | null,
) {
  const name = os === "ios" ? "iOS" : os === "android" ? "Android" : os;
  return `${name} ${osVersion} / アプリ ${appVersion ?? "不明"}`;
}

// Platform.Version is the API level on Android; Release is the OS version
// people know ("15"), so both go in.
function osVersion() {
  if (Platform.OS !== "android") return String(Platform.Version);
  const release = (Platform.constants as { Release?: string }).Release;
  return release
    ? `${release} (API ${Platform.Version})`
    : `API ${Platform.Version}`;
}

// Opens the owner's Google Form in the device browser, like the terms links.
export async function openContactForm() {
  const appVersion = await installedAppVersion()
    .then((value) => value.version)
    .catch(() => null);
  const url = contactFormUrl(
    contactEnvironment(Platform.OS, osVersion(), appVersion),
  );
  await Linking.openURL(url).catch(() => {});
}
