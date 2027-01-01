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

it("stays closed while another sign-out is under way or has worked", async () => {
  const app = device();
  const server = () => {
    let finish = () => {};
    let fail = () => {};
    const answer = new Promise<void>((resolve, reject) => {
      finish = resolve;
      fail = () => reject(new Error("offline"));
    });
    return { answer, finish, fail };
  };
  // A double tap: one fails first, the other ends the login.
  const [a, b] = [server(), server()];
  const first = app.signOut(a.answer);
  const second = app.signOut(b.answer);
  a.fail();
  await expect(first).rejects.toThrow("offline");
  app.sync();
  expect(app.content()).toBe("");
  b.finish();
  await second;
  app.sync();
  expect(app.content()).toBe("");

  // The other way round.
  app.gate.open();
  const [c, d] = [server(), server()];
  const third = app.signOut(c.answer);
  const fourth = app.signOut(d.answer);
  c.finish();
  await third;
  d.fail();
  await expect(fourth).rejects.toThrow("offline");
  app.sync();
  expect(app.content()).toBe("");

  // Nobody is signed out when both fail.
  app.gate.open();
  const [e, f] = [server(), server()];
  const both = [app.signOut(e.answer), app.signOut(f.answer)];
  e.fail();
  f.fail();
  await Promise.allSettled(both);
  app.sync();
  expect(app.content()).toBe("synced again");
});
