// The newer version takes over every open tab, and each of them may reload.
export const confirmReload = () =>
  window.confirm(
    "再読み込みします。入力中の内容がある場合は先に保存してください。",
  );

/** Whatever happens first; nothing here may keep the page from reloading. */
const atMost = (ms: number, promise: Promise<unknown>) =>
  Promise.race([promise, new Promise((resolve) => setTimeout(resolve, ms))]);

/**
 * Loads the page again with the newest files. A plain reload would be answered
 * by the service worker with the version it has kept, which may ask for files
 * that are gone from the server. Does nothing if the person declines.
 */
export async function reloadNewest() {
  const worker = await newWorker().catch(() => null);
  if (worker) {
    if (!confirmReload()) return;
    const active = new Promise((resolve) => {
      navigator.serviceWorker.addEventListener("controllerchange", resolve);
    });
    worker.postMessage({ type: "SKIP_WAITING" });
    await atMost(3000, active);
  }
  location.reload();
}

/** The next version's service worker, once it is ready to take over. */
async function newWorker(): Promise<ServiceWorker | null> {
  const registration = await navigator.serviceWorker?.getRegistration();
  if (!registration) return null;
  await atMost(
    5000,
    registration.update().catch(() => {}),
  );
  const { installing } = registration;
  if (installing)
    await atMost(
      10_000,
      new Promise((resolve) => {
        installing.addEventListener("statechange", resolve, { once: true });
      }),
    );
  return registration.waiting;
}
