// Better Auth's Expo client keeps the session cookie and a cached copy of the
// session in the secure store under `<storagePrefix>_cookie` and
// `<storagePrefix>_session_data`. Both are reset to "{}" on sign-out.
interface AsyncStorage {
  getItemAsync(key: string): Promise<string | null>;
  setItemAsync(key: string, value: string): Promise<void>;
}

export function sessionStorageKeys(storagePrefix: string) {
  return [`${storagePrefix}_cookie`, `${storagePrefix}_session_data`];
}

// Resets whatever sign-out left behind. Returns true if something was left.
export async function clearStoredSession(
  storage: AsyncStorage,
  storagePrefix: string,
) {
  let cleared = false;
  for (const key of sessionStorageKeys(storagePrefix)) {
    const value = await storage.getItemAsync(key);
    if (value && value !== "{}") {
      await storage.setItemAsync(key, "{}");
      cleared = true;
    }
  }
  return cleared;
}
