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
