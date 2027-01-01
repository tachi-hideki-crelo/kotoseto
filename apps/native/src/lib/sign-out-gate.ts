// Signing out clears the device first and ends the login after that. A sync
// that starts in between would put the content back, so none may start.
export function createSignOutGate() {
  let closed = false;
  return {
    isClosed: () => closed,
    // Stays closed after a sign-out that worked, until there is a user again.
    async run<T>(signOut: () => Promise<T>): Promise<T> {
      closed = true;
      try {
        return await signOut();
      } catch (cause) {
        closed = false;
        throw cause;
      }
    },
    open() {
      closed = false;
    },
  };
}
