import { describe, expect, it, vi } from "vitest";
import { LayoutWrites } from "../apps/web/src/lib/layout-writes";
import { DEFAULT_LAYOUT, type Layout } from "../packages/shared/src/index";

function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function setup() {
  const responses = [
    deferred<number>(),
    deferred<number>(),
    deferred<number>(),
  ];
  let current = { layout: DEFAULT_LAYOUT, version: 3 };
  const pending = vi.fn(),
    error = vi.fn();
  const confirm = vi.fn((layout: Layout, version: number) => {
    current = { layout, version };
  });
  const write = vi.fn(
    (_layout: Layout, _version: number) =>
      responses[write.mock.calls.length - 1].promise,
  );
  const queue = new LayoutWrites({
    read: () => current,
    pending,
    confirm,
    write,
    error,
  });
  return {
    queue,
    pending,
    error,
    confirm,
    write,
    responses,
    setCurrent: (layout: Layout, version: number) => {
      current = { layout, version };
    },
  };
}
describe("optimistic layout writes", () => {
  it("publishes every edit immediately and serializes acknowledged versions without losing a rapid resize/reorder", async () => {
    const { queue, pending, write, confirm, responses } = setup();
    const first = queue.save((layout) => ({
      ...layout,
      views: [...layout.views].reverse(),
    }));
    const second = queue.save((layout) => ({
      ...layout,
      views: layout.views.map((v, i) => (i === 0 ? { ...v, width: 2 } : v)),
    }));
    expect(pending).toHaveBeenCalledTimes(2);
    expect(pending.mock.calls[1][0].views[0]).toMatchObject({
      id: DEFAULT_LAYOUT.views.at(-1)?.id,
      width: 2,
    });
    await Promise.resolve();
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0][1]).toBe(3);
    responses[0].resolve(4);
    await first;
    await Promise.resolve();
    expect(write).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[1][1]).toBe(4);
    expect(pending).not.toHaveBeenCalledWith(null);
    responses[1].resolve(5);
    await second;
    expect(confirm.mock.calls.at(-1)?.[0]).toEqual(pending.mock.calls[1][0]);
    expect(pending).toHaveBeenLastCalledWith(null);
  });
  it("cancels the rest of a failed batch, retains acknowledged edits and rebases the next batch", async () => {
    const { queue, error, write, confirm, responses, setCurrent } = setup();
    const first = queue.save({ ...DEFAULT_LAYOUT, theme: "dark" });
    const second = queue.save((layout) => ({
      ...layout,
      summaryCards: ["all"],
    }));
    const third = queue.save((layout) => ({
      ...layout,
      summaryCards: ["today"],
    }));
    const failed = Promise.allSettled([second, third]);
    responses[0].resolve(4);
    await first;
    const conflict = new Error("newer layout exists");
    responses[1].reject(conflict);
    expect(await failed).toEqual([
      { status: "rejected", reason: conflict },
      { status: "rejected", reason: conflict },
    ]);
    expect(write).toHaveBeenCalledTimes(2);
    expect(error).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledTimes(1);
    setCurrent({ ...DEFAULT_LAYOUT, theme: "light" }, 9);
    const next = queue.save((layout) => ({
      ...layout,
      summaryCards: ["overdue"],
    }));
    await Promise.resolve();
    expect(write.mock.calls[2]).toEqual([
      { ...DEFAULT_LAYOUT, theme: "light", summaryCards: ["overdue"] },
      9,
    ]);
    responses[2].resolve(10);
    await next;
  });
  it("also cancels queued edits when a write rejects without an Error object", async () => {
    const { queue, write, error, responses } = setup();
    const results = Promise.allSettled([
      queue.save(DEFAULT_LAYOUT),
      queue.save(DEFAULT_LAYOUT),
    ]);
    responses[0].reject(undefined);
    expect((await results).map((result) => result.status)).toEqual([
      "rejected",
      "rejected",
    ]);
    expect(write).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledTimes(1);
  });
});
