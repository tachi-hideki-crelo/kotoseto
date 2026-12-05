import { contactFormUrl } from "@taskroom/shared";
import { Linking, Platform } from "react-native";
import { installedAppVersion } from "./app-updates";

// Only the platform and versions go into the form; nothing names the person.
export function contactEnvironment(
  os: string,
  osVersion: string | null,
  appVersion: string | null,
) {
  const name = os === "ios" ? "iOS" : os === "android" ? "Android" : os;
  const platform = osVersion ? `${name} ${osVersion}` : name;
  return `${platform} / アプリ ${appVersion ?? "不明"}`;
}

// Platform.Version is the API level on Android; Release is the OS version
// people know ("15"), so both go in.
function osVersion() {
  // Undefined outside iOS and Android (a web export, for one).
  if (Platform.Version === undefined) return null;
  if (Platform.OS !== "android") return String(Platform.Version);
  const release = (Platform.constants as { Release?: string } | undefined)
    ?.Release;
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
