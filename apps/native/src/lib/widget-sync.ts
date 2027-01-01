// Reads the widgets' content after a task sync and hands it to the device.
// Never rejects: the tasks themselves are already up to date.
export async function syncWidgets<T>(options: {
  read: () => Promise<T>;
  publish: (data: T) => Promise<void>;
  clear: () => Promise<void>;
  loseLogin: () => Promise<void>;
  // False once this sync was aborted or replaced by a newer one.
  isCurrent: () => boolean;
  unauthorized: (cause: unknown) => boolean;
}): Promise<void> {
  const clear = () => options.clear().catch(() => undefined);
  let data: T;
  try {
    data = await options.read();
  } catch (cause) {
    // Offline or a server error: the last content stays until it expires.
    if (options.isCurrent() && options.unauthorized(cause))
      await options.loseLogin().catch(clear);
    return;
  }
  if (!options.isCurrent()) return;
  try {
    await options.publish(data);
  } catch {
    // A half-finished write could leave another account's content behind.
    if (options.isCurrent()) await clear();
  }
}
