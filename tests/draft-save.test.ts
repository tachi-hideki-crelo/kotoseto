import { describe, expect, it } from "vitest";
import {
  type DraftSaveInput,
  type DraftSaveMemory,
  saveDraftKeepingInput,
} from "../packages/shared/src/index";

type Request = DraftSaveInput<{ title: string }> & { operationId: string };

function memory(): DraftSaveMemory {
  return {
    pending: { current: null },
    fallback: { current: null },
    stale: { current: null },
  };
}

// A save that answers each call in turn: a draft, or an error to throw.
function server(answers: Array<{ code: string } | Error | "ok">) {
  const requests: Request[] = [];
  let count = 0;
  const save = async (request: Request) => {
    requests.push(request);
    const answer = answers[requests.length - 1] ?? "ok";
    if (answer !== "ok") throw answer;
    count += 1;
    return { id: request.id ?? `new-${count}`, version: 1 };
  };
  return { save, requests };
}

let ids = 0;
const newId = () => `op-${++ids}`;
const fields = { title: "下書き" };

describe("saving a draft without losing input (web and phone)", () => {
  it("saves once and forgets the operation", async () => {
    const mem = memory();
    const { save, requests } = server(["ok"]);
    const result = await saveDraftKeepingInput({
      input: { projectId: null, fields },
      record: null,
      memory: mem,
      save,
      newId,
    });
    expect(result.separate).toBe(false);
    expect(requests).toHaveLength(1);
    expect(mem.pending.current).toBeNull();
  });

  it("resends a failed save with the same operation", async () => {
    const mem = memory();
    const { save, requests } = server([new Error("network"), "ok"]);
    const input = { projectId: null, fields };
    await expect(
      saveDraftKeepingInput({ input, record: null, memory: mem, save, newId }),
    ).rejects.toThrow("network");
    await saveDraftKeepingInput({
      input,
      record: null,
      memory: mem,
      save,
      newId,
    });
    expect(requests[1]?.operationId).toBe(requests[0]?.operationId);
  });

  it("keeps the input as a new draft when the one it updates changed", async () => {
    const mem = memory();
    const record = { id: "draft-1", version: 2 };
    const { save, requests } = server([{ code: "CONFLICT" }, "ok"]);
    const result = await saveDraftKeepingInput({
      input: { id: "draft-1", version: 2, projectId: null, fields },
      record,
      memory: mem,
      save,
      newId,
    });
    expect(result.separate).toBe(true);
    expect(requests[1]).not.toHaveProperty("id");
    expect(requests[1]?.operationId).not.toBe(requests[0]?.operationId);
  });

  it("goes straight to a new draft once the version is known stale", async () => {
    const mem = memory();
    const record = { id: "draft-1", version: 2 };
    const input = { id: "draft-1", version: 2, projectId: null, fields };
    const first = server([{ code: "CONFLICT" }, new Error("network")]);
    await expect(
      saveDraftKeepingInput({
        input,
        record,
        memory: mem,
        save: first.save,
        newId,
      }),
    ).rejects.toThrow("network");
    const second = server(["ok"]);
    const result = await saveDraftKeepingInput({
      input,
      record,
      memory: mem,
      save: second.save,
      newId,
    });
    expect(result.separate).toBe(true);
    // No update was asked again, and the fallback kept its operation.
    expect(second.requests).toHaveLength(1);
    expect(second.requests[0]?.operationId).toBe(
      first.requests[1]?.operationId,
    );
  });

  it("saves under a new operation when a replayed creation is gone", async () => {
    const mem = memory();
    const { save, requests } = server([{ code: "NOT_FOUND" }, "ok"]);
    const result = await saveDraftKeepingInput({
      input: { projectId: null, fields },
      record: null,
      memory: mem,
      save,
      newId,
    });
    expect(result.separate).toBe(false);
    expect(requests[1]?.operationId).not.toBe(requests[0]?.operationId);
  });

  it("saves the fallback under a new operation when its replay is gone", async () => {
    const mem = memory();
    const record = { id: "draft-1", version: 2 };
    const { save, requests } = server([
      { code: "CONFLICT" },
      { code: "NOT_FOUND" },
      "ok",
    ]);
    const result = await saveDraftKeepingInput({
      input: { id: "draft-1", version: 2, projectId: null, fields },
      record,
      memory: mem,
      save,
      newId,
    });
    expect(result.separate).toBe(true);
    expect(requests[2]?.operationId).not.toBe(requests[1]?.operationId);
  });

  it("shows other failures as they are", async () => {
    const { save } = server([{ code: "BAD_REQUEST" }]);
    await expect(
      saveDraftKeepingInput({
        input: { projectId: null, fields },
        record: null,
        memory: memory(),
        save,
        newId,
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});
