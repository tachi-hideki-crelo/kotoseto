import { describe, expect, it, vi } from "vitest";
import { ViewSave } from "../apps/native/src/lib/view-save";

describe("native view save and navigation", () => {
  it("serializes rapid Save presses and settles state before one navigation", async () => {
    const controller = new ViewSave();
    let release = () => {};
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    const events: string[] = [];
    const actions = {
      write: vi.fn(async () => {
        await blocked;
        events.push("write");
      }),
      refresh: vi.fn(async () => {
        events.push("refresh");
        return true;
      }),
      settled: () => {
        expect(controller.busy).toBe(false);
        events.push("settled");
      },
      leave: vi.fn(() => {
        events.push("leave");
      }),
    };
    const saving = controller.run(actions);
    await controller.run(actions);
    expect(actions.write).toHaveBeenCalledTimes(1);
    release();
    await saving;
    await controller.run(actions);
    expect(events).toEqual(["write", "refresh", "settled", "leave"]);
    expect(actions.leave).toHaveBeenCalledTimes(1);
  });
  it.each([false, "error"])(
    "retries only loading when refresh fails (%s), preserving the committed view",
    async (result) => {
      const controller = new ViewSave();
      const write = vi.fn(async () => {}),
        leave = vi.fn(),
        settled = vi.fn();
      const refresh = vi.fn(async () => {
        if (result === "error") throw new Error("network");
        return false;
      });
      const first = controller.run({ write, refresh, leave, settled });
      if (result === "error") await expect(first).rejects.toThrow("network");
      else expect(await first).toBe(false);
      expect(controller.saved).toBe(true);
      expect(controller.busy).toBe(false);
      expect(leave).not.toHaveBeenCalled();
      expect(
        await controller.run({
          write,
          refresh: async () => true,
          leave,
          settled,
        }),
      ).toBe(true);
      expect(write).toHaveBeenCalledTimes(1);
      expect(leave).toHaveBeenCalledTimes(1);
      expect(settled).toHaveBeenCalledTimes(2);
    },
  );
  it("keeps a failed write retryable and never leaves or reloads before it succeeds", async () => {
    const controller = new ViewSave(),
      refresh = vi.fn(async () => true),
      leave = vi.fn(),
      settled = vi.fn();
    await expect(
      controller.run({
        write: async () => {
          throw new Error("conflict");
        },
        refresh,
        leave,
        settled,
      }),
    ).rejects.toThrow("conflict");
    expect(controller.saved).toBe(false);
    expect(controller.busy).toBe(false);
    expect(refresh).not.toHaveBeenCalled();
    expect(leave).not.toHaveBeenCalled();
    await controller.run({ write: async () => {}, refresh, leave, settled });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(leave).toHaveBeenCalledTimes(1);
  });
});
