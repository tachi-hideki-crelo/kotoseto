import { describe, expect, it } from "vitest";
import {
  taskDraftFields,
  taskDraftFieldsSchema,
  taskDraftLabel,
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
    // A time without its date is dropped with it.
    expect(
      taskDraftFields({ ...form, dueDate: "", dueTime: "18:00" }).dueTime,
    ).toBe("");
    expect(taskDraftFieldsSchema.safeParse(taskDraftFields(form)).success).toBe(
      true,
    );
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
