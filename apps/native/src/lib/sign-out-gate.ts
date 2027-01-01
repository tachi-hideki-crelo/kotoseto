// Signing out clears the device first and ends the login after that. A sync
// that starts in between would put the content back, so none may start.
export function createSignOutGate() {
  // Two can overlap, such as after a double tap. One that fails says nothing
  // about the other, which may still end the login or already has.
  let running = 0;
  let signedOut = false;
  return {
    isClosed: () => running > 0 || signedOut,
    // Stays closed after a sign-out that worked, until there is a user again.
    async run<T>(signOut: () => Promise<T>): Promise<T> {
      running += 1;
      try {
        const result = await signOut();
        signedOut = true;
        return result;
      } finally {
        running -= 1;
      }
    },
    open() {
      signedOut = false;
    },
  };
}
