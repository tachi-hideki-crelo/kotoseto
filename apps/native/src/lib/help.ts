import { Linking } from "react-native";
import { API_ORIGIN } from "./auth";

// The usage guide is a web page (/help) so its text can change without an
// app release. A failed open leaves the settings screen as it is.
export function openHelpPage(): void {
  void Linking.openURL(`${API_ORIGIN}/help`).catch(() => {});
}
