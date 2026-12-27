import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { reloadNewest } from "../apps/web/src/lib/reload";

const reload = vi.fn();
const confirm = vi.fn();
const container = new EventTarget() as EventTarget & {
  getRegistration: ReturnType<typeof vi.fn>;
};
beforeEach(() => {
  reload.mockReset();
  confirm.mockReset().mockReturnValue(true);
  vi.stubGlobal("window", { confirm });
  container.getRegistration = vi.fn();
  vi.stubGlobal("location", { reload });
  vi.stubGlobal("navigator", { serviceWorker: container });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const worker = () => Object.assign(new EventTarget(), { postMessage: vi.fn() });

it("reloads at once without a service worker", async () => {
  vi.stubGlobal("navigator", {});
  await reloadNewest();
  expect(reload).toHaveBeenCalledOnce();
});

it("reloads when there is no newer version or no connection", async () => {
  container.getRegistration.mockResolvedValue({
    update: () => Promise.reject(new Error("offline")),
    installing: null,
    waiting: null,
  });
  await reloadNewest();
  expect(confirm).not.toHaveBeenCalled();
  expect(reload).toHaveBeenCalledOnce();
});

it("leaves the other tabs alone when the person declines", async () => {
  confirm.mockReturnValue(false);
  const next = worker();
  container.getRegistration.mockResolvedValue({
    update: async () => {},
    installing: null,
    waiting: next,
  });
  await reloadNewest();
  expect(confirm).toHaveBeenCalledExactlyOnceWith(
    "再読み込みします。入力中の内容がある場合は先に保存してください。",
  );
  expect(next.postMessage).not.toHaveBeenCalled();
  expect(reload).toHaveBeenCalledOnce();
});

it("reloads when the look for a newer version gets no answer", async () => {
  vi.useFakeTimers();
  container.getRegistration.mockResolvedValue({
    update: () => new Promise(() => {}),
    installing: null,
    waiting: null,
  });
  void reloadNewest();
  await vi.advanceTimersByTimeAsync(5000);
  expect(reload).toHaveBeenCalledOnce();
});

it("lets the newer version take over before it reloads", async () => {
  const next = worker();
  const registration = {
    installing: null as unknown,
    waiting: null as unknown,
    update: async () => {
      registration.installing = next;
    },
  };
  container.getRegistration.mockResolvedValue(registration);
  const done = reloadNewest();
  await new Promise((resolve) => setTimeout(resolve));
  expect(next.postMessage).not.toHaveBeenCalled();
  registration.waiting = next;
  next.dispatchEvent(new Event("statechange"));
  await vi.waitFor(() =>
    expect(next.postMessage).toHaveBeenCalledExactlyOnceWith({
      type: "SKIP_WAITING",
    }),
  );
  expect(reload).not.toHaveBeenCalled();
  container.dispatchEvent(new Event("controllerchange"));
  await done;
  expect(reload).toHaveBeenCalledOnce();
});

it("reloads all the same when the newer version does not take over", async () => {
  vi.useFakeTimers();
  container.getRegistration.mockResolvedValue({
    update: async () => {},
    installing: null,
    waiting: worker(),
  });
  const done = reloadNewest();
  await vi.advanceTimersByTimeAsync(3000);
  await done;
  expect(reload).toHaveBeenCalledOnce();
});
