import { QueryClient, QueryObserver } from "@tanstack/react-query";
import type { Snapshot } from "@taskroom/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { refreshWorkspaceSnapshot } from "../apps/web/src/lib/refresh-workspace";

const key = ["workspace"];
const clients: QueryClient[] = [];
const cleanups: (() => void)[] = [];
function snapshot(userId = "owner", friends: string[] = []): Snapshot {
  return {
    user: {
      id: userId,
      name: "検証ユーザー",
      email: `${userId}@example.test`,
      image: null,
    },
    friendUserIds: friends,
  } as Snapshot;
}
function setup(read: () => Promise<Snapshot | null>, enabled = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  client.setQueryData(key, snapshot());
  const observer = new QueryObserver(client, {
    queryKey: key,
    queryFn: read,
    enabled,
  });
  cleanups.push(observer.subscribe(() => {}));
  return client;
}
beforeEach(() => vi.stubGlobal("navigator", { onLine: true }));
afterEach(() => {
  for (const unsubscribe of cleanups.splice(0)) unsubscribe();
  for (const client of clients.splice(0)) client.clear();
  vi.unstubAllGlobals();
});

describe("explicit friend workspace refresh", () => {
  it("performs a guarded read even when ordinary invalidation skips the disabled observer", async () => {
    const next = snapshot("owner", ["member"]);
    const read = vi.fn(async () => next);
    const client = setup(read);
    await client.invalidateQueries({ queryKey: key }, { throwOnError: true });
    expect(read).not.toHaveBeenCalled();
    client.setQueryData(key, snapshot(), { updatedAt: Date.now() + 60_000 });
    await expect(refreshWorkspaceSnapshot(client, "owner")).resolves.toBe(next);
    expect(read).toHaveBeenCalledTimes(1);
    expect(client.getQueryData(key)).toEqual(next);
  });

  it("retains failed recovery offline and reads again after reconnecting", async () => {
    const next = snapshot("owner", ["member"]);
    const read = vi
      .fn<() => Promise<Snapshot>>()
      .mockRejectedValueOnce(new Error("Synthetic read failure"))
      .mockResolvedValue(next);
    const client = setup(read);
    await expect(refreshWorkspaceSnapshot(client, "owner")).rejects.toThrow(
      "Synthetic read failure",
    );
    expect(client.getQueryState(key)?.status).toBe("error");
    vi.stubGlobal("navigator", { onLine: false });
    await expect(refreshWorkspaceSnapshot(client, "owner")).rejects.toThrow(
      "オンライン",
    );
    expect(read).toHaveBeenCalledTimes(1);
    expect(client.getQueryState(key)?.status).toBe("error");
    vi.stubGlobal("navigator", { onLine: true });
    await expect(refreshWorkspaceSnapshot(client, "owner")).resolves.toBe(next);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("does not complete from a request started before the mutation", async () => {
    let resolveOld: (value: Snapshot) => void = () => {
      throw new Error("Old read not started");
    };
    const oldRead = new Promise<Snapshot>((resolve) => {
      resolveOld = resolve;
    });
    const next = snapshot("owner", ["member"]);
    const read = vi
      .fn<() => Promise<Snapshot>>()
      .mockImplementationOnce(() => oldRead)
      .mockResolvedValue(next);
    const client = setup(read, true);
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    await expect(refreshWorkspaceSnapshot(client, "owner")).resolves.toBe(next);
    expect(read).toHaveBeenCalledTimes(2);
    resolveOld(snapshot());
    await Promise.resolve();
    await Promise.resolve();
    expect(client.getQueryData(key)).toEqual(next);
  });

  it("does not report success for a lost session or a different account", async () => {
    const read = vi
      .fn<() => Promise<Snapshot | null>>()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(snapshot("another-account"));
    const client = setup(read);
    await expect(refreshWorkspaceSnapshot(client, "owner")).rejects.toThrow(
      "ログイン状態",
    );
    await expect(refreshWorkspaceSnapshot(client, "owner")).rejects.toThrow(
      "ログイン状態",
    );
    expect(read).toHaveBeenCalledTimes(2);
  });
});
