import { expect, it } from "vitest";
import { createSignOutGate } from "../apps/native/src/lib/sign-out-gate";

// What the workspace does: clear the device, then end the login on the server.
function device() {
  const gate = createSignOutGate();
  let content = "tasks";
  return {
    gate,
    content: () => content,
    // The minute timer, or coming back to the app.
    sync() {
      if (!gate.isClosed()) content = "synced again";
    },
    signOut: (server: Promise<void>) =>
      gate.run(async () => {
        content = "";
        await server;
      }),
  };
}

it("keeps a sync from restoring what signing out has just cleared", async () => {
  const app = device();
  let finish = () => {};
  const signedOut = app.signOut(
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );
  app.sync();
  expect(app.content()).toBe("");
  finish();
  await signedOut;
  // The user's state follows a moment later.
  app.sync();
  expect(app.content()).toBe("");
  app.gate.open();
  app.sync();
  expect(app.content()).toBe("synced again");
});

it("lets the app sync again when signing out failed", async () => {
  const app = device();
  await expect(app.signOut(Promise.reject(new Error("500")))).rejects.toThrow(
    "500",
  );
  app.sync();
  expect(app.content()).toBe("synced again");
});
