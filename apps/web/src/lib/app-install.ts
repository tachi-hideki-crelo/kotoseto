// The Web Install API (desktop Chrome and Edge 158 and later). TypeScript's
// DOM types do not have it yet.
type InstallNavigator = Navigator & {
  install?: () => Promise<unknown>;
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
// `id` in the manifest (vite.config.ts). Cancelling its dialog is not an error.
export async function installApp() {
  try {
    await (navigator as InstallNavigator).install?.();
  } catch (cause) {
    if (!(cause instanceof DOMException && cause.name === "AbortError"))
      throw cause;
  }
}
