import { expect, it, vi } from "vitest";
import { syncWidgets } from "../apps/native/src/lib/widget-sync";

function setup(overrides: Partial<Parameters<typeof syncWidgets>[0]> = {}) {
  const options = {
    read: vi.fn(async (): Promise<unknown> => "tasks"),
    publish: vi.fn(async () => undefined),
    clear: vi.fn(async () => undefined),
    loseLogin: vi.fn(async () => undefined),
    isCurrent: () => true,
    unauthorized: (cause: unknown) =>
      cause instanceof Error && cause.message === "401",
    ...overrides,
  };
  return { options, run: () => syncWidgets(options) };
}
const failing = (message: string) =>
  vi.fn(async () => {
    throw new Error(message);
  });

it("publishes what it read", async () => {
  const { options, run } = setup();
  expect(await run()).toBe(true);
  expect(options.publish).toHaveBeenCalledWith("tasks");
  expect(options.clear).not.toHaveBeenCalled();
});

it("keeps the last widget content when only the widget read fails", async () => {
  const { options, run } = setup({ read: failing("500") });
  expect(await run()).toBe(false);
  expect(options.publish).not.toHaveBeenCalled();
  expect(options.clear).not.toHaveBeenCalled();
});

it("leaves a refused login to the widget's own key", async () => {
  const { options, run } = setup({ read: failing("401") });
  await run();
  expect(options.loseLogin).toHaveBeenCalledOnce();
  expect(options.clear).not.toHaveBeenCalled();
  // If even that fails, nothing vouches for the content any more.
  const broken = setup({
    read: failing("401"),
    loseLogin: failing("storage"),
  });
  await broken.run();
  expect(broken.options.clear).toHaveBeenCalledOnce();
});

it("clears a half-written widget so another account's content cannot stay", async () => {
  const { options, run } = setup({ publish: failing("storage") });
  await run();
  expect(options.clear).toHaveBeenCalledOnce();
});

it("leaves the widget alone once the sync was replaced", async () => {
  let current = true;
  const read = vi.fn(async () => {
    current = false;
    return "old";
  });
  const { options, run } = setup({ read, isCurrent: () => current });
  await run();
  expect(options.publish).not.toHaveBeenCalled();
  const refused = setup({ read: failing("401"), isCurrent: () => false });
  await refused.run();
  expect(refused.options.clear).not.toHaveBeenCalled();
  expect(refused.options.loseLogin).not.toHaveBeenCalled();
});

it("does not fail the task sync when clearing fails too", async () => {
  const { run } = setup({
    publish: failing("storage"),
    clear: failing("storage"),
  });
  await expect(run()).resolves.toBe(false);
});
