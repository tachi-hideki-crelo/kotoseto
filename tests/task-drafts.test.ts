import { describe, expect, it } from "vitest";
import {
  draftSaveFailure,
  OPERATION_REUSED_MESSAGE,
  sameRecurrence,
  taskDraftFields,
  taskDraftFieldsSchema,
  taskDraftLabel,
  taskDraftVersionKey,
} from "../packages/shared/src/index";

const form = {
  title: "下書き",
  description: "",
  status: "todo" as const,
  priority: "none" as const,
  assigneeId: null,
  startDate: "",
  startTime: "",
  dueDate: "2026-12-01",
  dueTime: "18:00",
  recurrence: null,
};

describe("task draft fields", () => {
  it("keeps what the form holds and drops half-typed dates and times", () => {
    expect(taskDraftFields(form)).toMatchObject({
      dueDate: "2026-12-01",
      dueTime: "18:00",
      completionNotificationsEnabled: null,
    });
    expect(
      taskDraftFields({ ...form, dueTime: "1", startDate: "2026-1" }),
    ).toMatchObject({ dueTime: "", startDate: "", startTime: "" });
    // A date that is not on the calendar is dropped, with its time.
    expect(taskDraftFields({ ...form, dueDate: "2026-02-30" })).toMatchObject({
      dueDate: "",
      dueTime: "",
    });
    expect(
      taskDraftFieldsSchema.safeParse({
        ...taskDraftFields(form),
        startDate: "2026-13-45",
      }).success,
    ).toBe(false);
    // A time without its date is dropped with it.
    expect(
      taskDraftFields({ ...form, dueDate: "", dueTime: "18:00" }).dueTime,
    ).toBe("");
    expect(taskDraftFieldsSchema.safeParse(taskDraftFields(form)).success).toBe(
      true,
    );
    // Out-of-range times are dropped, and a time is kept only with its date.
    expect(taskDraftFields({ ...form, dueTime: "99:99" }).dueTime).toBe("");
    expect(taskDraftFields({ ...form, dueTime: "23:59" }).dueTime).toBe(
      "23:59",
    );
    expect(
      taskDraftFieldsSchema.safeParse({ ...taskDraftFields(form), dueDate: "" })
        .success,
    ).toBe(false);
    expect(
      taskDraftFieldsSchema.safeParse({
        ...taskDraftFields(form),
        dueTime: "24:00",
      }).success,
    ).toBe(false);
  });

  it("names a draft by its title, else by its first line", () => {
    expect(taskDraftLabel({ title: " 買い物 ", description: "" })).toBe(
      "買い物",
    );
    expect(taskDraftLabel({ title: "", description: "牛乳\n卵" })).toBe(
      "（無題）牛乳",
    );
    expect(taskDraftLabel({ title: "", description: " " })).toBe(
      "（無題の下書き）",
    );
  });
});

describe("saving a draft that failed", () => {
  it("keeps the input as a new draft when the one it updates changed", () => {
    expect(draftSaveFailure({ code: "CONFLICT" }, true)).toBe("fallback");
    expect(draftSaveFailure({ code: "NOT_FOUND" }, true)).toBe("fallback");
  });

  it("saves again under a new operation when a replayed creation is gone", () => {
    expect(draftSaveFailure({ code: "NOT_FOUND" }, false)).toBe("retry");
    // The limit or a conflict on a creation is shown as it is.
    expect(draftSaveFailure({ code: "CONFLICT" }, false)).toBe("fail");
    expect(draftSaveFailure({ code: "BAD_REQUEST" }, false)).toBe("fail");
  });

  it("never treats a reused operation as a change elsewhere", () => {
    expect(
      draftSaveFailure(
        { code: "CONFLICT", message: OPERATION_REUSED_MESSAGE },
        true,
      ),
    ).toBe("fail");
    expect(draftSaveFailure(new Error("network"), true)).toBe("fail");
    expect(draftSaveFailure(null, true)).toBe("fail");
  });

  it("names one version of one draft", () => {
    expect(taskDraftVersionKey({ id: "a", version: 2 })).toBe("a:2");
  });
});

describe("cutting long text", () => {
  it("never splits a character made of two UTF-16 units", () => {
    const title = `${"あ".repeat(199)}😀`;
    expect(taskDraftFields({ ...form, title }).title).toBe("あ".repeat(199));
    expect(
      taskDraftFieldsSchema.safeParse(taskDraftFields({ ...form, title }))
        .success,
    ).toBe(true);
    // The label made from the first line is cut the same way.
    expect(
      taskDraftLabel({ title: "", description: `${"い".repeat(39)}😀続き` }),
    ).toBe(`（無題）${"い".repeat(39)}`);
    const description = `${"a".repeat(9999)}😀`;
    expect(taskDraftFields({ ...form, description }).description).toBe(
      "a".repeat(9999),
    );
  });
});

describe("comparing repeat settings", () => {
  it("ignores the order of keys", () => {
    const rule = { frequency: "weekly", interval: 1 } as never;
    const reordered = { interval: 1, frequency: "weekly" } as never;
    expect(sameRecurrence(rule, reordered)).toBe(true);
    expect(
      sameRecurrence(rule, { ...(rule as object), interval: 2 } as never),
    ).toBe(false);
    expect(sameRecurrence(null, null)).toBe(true);
    expect(sameRecurrence(rule, null)).toBe(false);
  });
});

describe("the stored draft length", () => {
  it("allows exactly the table's limit and refuses one character more", async () => {
    const { draftData, TASK_DRAFT_DATA_LIMIT } = await import(
      "../packages/api/src/drafts"
    );
    const base = taskDraftFields(form);
    const empty = JSON.stringify({ ...base, description: "" }).length;
    const exact = {
      ...base,
      description: "a".repeat(TASK_DRAFT_DATA_LIMIT - empty),
    };
    expect(draftData(exact)).toHaveLength(TASK_DRAFT_DATA_LIMIT);
    expect(() =>
      draftData({ ...exact, description: `${exact.description}a` }),
    ).toThrow("下書きが長すぎる");
  });
});

describe("the draft a save answers with", () => {
  it("keeps the version it wrote as the base, even when changed since", async () => {
    const { asWritten } = await import("../packages/api/src/drafts");
    const fields = taskDraftFields(form);
    const read = {
      id: "draft-1",
      projectId: null,
      fields: { ...fields, title: "ほかの端末" },
      version: 3,
      createdAt: "2026-11-24T00:00:00.000Z",
      updatedAt: "2026-11-24T00:00:02.000Z",
    };
    expect(asWritten(read, 3, fields, "x")).toBe(read);
    expect(asWritten(read, 2, fields, "2026-11-24T00:00:01.000Z")).toEqual({
      ...read,
      version: 2,
      fields,
      updatedAt: "2026-11-24T00:00:01.000Z",
    });
  });
});
