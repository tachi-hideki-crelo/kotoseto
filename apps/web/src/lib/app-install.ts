// The Web Install API (desktop Chrome and Edge 158 and later). TypeScript's
// DOM types do not have it yet. Check canInstallApp() before the call.
type InstallNavigator = Navigator & {
  install: () => Promise<unknown>;
  userAgentData?: { platform?: string };
};

export function canInstallApp() {
  const { install, userAgentData } = navigator as InstallNavigator;
  return (
    typeof install === "function" &&
    // Android has its own app.
    userAgentData?.platform !== "Android" &&
    // Anything but a browser tab is the window of the installed app.
    matchMedia("(display-mode: browser)").matches
  );
}

// Installs this site. The browser needs a click just before the call, and an
// `id` in the manifest (vite.config.ts). Returns false when the user
// cancels the browser's dialog.
export async function installApp() {
  try {
    await (navigator as InstallNavigator).install();
    return true;
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === "AbortError")
      return false;
    throw cause;
  }
}
