/**
 * Loads the page again with the newest files. A plain reload would be answered
 * by the service worker with the version it has kept, which may ask for files
 * that are gone from the server.
 */
export async function reloadNewest() {
  const worker = await newWorker().catch(() => null);
  if (worker) {
    const active = new Promise((resolve) => {
      navigator.serviceWorker.addEventListener("controllerchange", resolve);
      setTimeout(resolve, 3000);
    });
    worker.postMessage({ type: "SKIP_WAITING" });
    await active;
  }
  location.reload();
}

/** The next version's service worker, once it is ready to take over. */
async function newWorker(): Promise<ServiceWorker | null> {
  const registration = await navigator.serviceWorker?.getRegistration();
  if (!registration) return null;
  await registration.update().catch(() => {});
  const { installing } = registration;
  if (installing)
    await new Promise<void>((resolve) => {
      installing.addEventListener("statechange", () => resolve(), {
        once: true,
      });
      setTimeout(resolve, 10_000);
    });
  return registration.waiting;
}
