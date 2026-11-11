import type { Snapshot } from "@taskroom/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
  values: [] as unknown[],
  index: 0,
  effects: [] as Array<() => unknown>,
  generation: "before-revocation",
  query: { data: undefined as Snapshot | null | undefined, isError: true },
  queryFn: async (): Promise<unknown> => null,
  snapshot: vi.fn(),
  load: vi.fn(),
  sockets: [] as Array<{ onmessage?: (event: { data: string }) => void }>,
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useCallback: (value: unknown) => value,
  useRef: <T>(value: T) => ({ current: value }),
  useEffect: (effect: () => unknown) => {
    fake.effects.push(effect);
  },
  useState: <T>(initial: T) => {
    const index = fake.index++;
    if (!(index in fake.values)) fake.values[index] = initial;
    return [
      fake.values[index],
      (value: T) => {
        fake.values[index] = value;
      },
    ];
  },
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryFn: typeof fake.queryFn }) => {
    fake.queryFn = options.queryFn;
    return fake.query;
  },
  useQueryClient: () => ({
    invalidateQueries: async () => {},
    setQueryData: (_: unknown, data: Snapshot | null) => {
      fake.query.data = data;
    },
  }),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
vi.mock("../apps/web/src/lib/api", () => ({
  api: { snapshot: fake.snapshot },
  unauthorized: (error: { code?: string }) => error?.code === "UNAUTHORIZED",
}));
vi.mock("../apps/web/src/lib/cache", () => ({
  cacheGeneration: () => fake.generation,
  clearCache: async () => {
    fake.generation = "revoked";
  },
  loadCache: fake.load,
  saveCache: async () => {},
}));

import { useWorkspace } from "../apps/web/src/lib/workspace";

const snapshot = {
  user: { id: "owner" },
  projects: [{ id: "private-project" }],
  serverTime: new Date().toISOString(),
  tasks: [{ title: "非公開の作業" }],
} as unknown as Snapshot;
function render() {
  fake.index = 0;
  fake.effects = [];
  return useWorkspace();
}
async function retainFallback() {
  render();
  fake.effects[0]();
  await vi.waitFor(() => expect(render().data).toBe(snapshot));
}
beforeEach(() => {
  fake.values = [];
  fake.generation = "before-revocation";
  fake.query = { data: undefined, isError: true };
  fake.sockets = [];
  fake.snapshot.mockReset();
  fake.load.mockReset().mockResolvedValue(snapshot);
  vi.stubGlobal("navigator", { onLine: true });
  vi.stubGlobal("window", { location: { origin: "http://localhost" } });
  vi.stubGlobal(
    "WebSocket",
    class {
      onmessage?: (event: { data: string }) => void;
      constructor() {
        fake.sockets.push(this);
      }
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

it("does not reuse an in-memory snapshot after a 401 followed by a network error", async () => {
  await retainFallback();
  fake.snapshot.mockRejectedValueOnce({ code: "UNAUTHORIZED" });
  expect(await fake.queryFn()).toBeNull();
  fake.query = { data: undefined, isError: true };
  expect(render().data).toBeUndefined();
});

it("does not reuse an in-memory snapshot after an access-revoked socket message", async () => {
  await retainFallback();
  fake.query = { data: snapshot, isError: false };
  render();
  fake.effects[3]();
  fake.sockets[0].onmessage?.({
    data: JSON.stringify({ type: "access-revoked" }),
  });
  fake.query = { data: undefined, isError: true };
  expect(render().data).toBeUndefined();
});

it("discards a cache read that resolves after its generation was revoked", async () => {
  let complete: ((snapshot: Snapshot) => void) | undefined;
  fake.load.mockImplementationOnce(
    () =>
      new Promise<Snapshot>((resolve) => {
        complete = resolve;
      }),
  );
  render();
  fake.effects[0]();
  fake.snapshot.mockRejectedValueOnce({ code: "UNAUTHORIZED" });
  await fake.queryFn();
  complete?.(snapshot);
  await Promise.resolve();
  await Promise.resolve();
  fake.query = { data: undefined, isError: true };
  expect(render().data).toBeUndefined();
  expect(fake.values[2]).toBeNull();
});
