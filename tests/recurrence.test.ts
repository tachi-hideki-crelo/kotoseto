import { describe, expect, it } from "vitest";
import {
  nextRecurrenceIndex,
  recurrenceDates,
  recurrenceRuleSchema,
  taskCreationSchema,
  taskFieldsSchema,
} from "../packages/shared/src/index";

const monthly = { unit: "month", interval: 1, advanceDays: 1 } as const;
describe("recurrence calendar rules", () => {
  it("adds a first-of-month deadline on the previous month's final day", () => {
    expect(
      recurrenceDates({ dueDate: "2026-10-01" }, monthly, 1),
    ).toMatchObject({ dueDate: "2026-11-01", addDate: "2026-10-31" });
    expect(
      recurrenceDates({ dueDate: "2026-01-01" }, monthly, 1),
    ).toMatchObject({ dueDate: "2026-02-01", addDate: "2026-01-31" });
    expect(
      recurrenceDates({ dueDate: "2026-01-01" }, monthly, 2),
    ).toMatchObject({ dueDate: "2026-03-01", addDate: "2026-02-28" });
  });
  it("keeps the original day when a shorter month clamps its deadline", () => {
    const anchor = { dueDate: "2026-01-31" };
    expect(recurrenceDates(anchor, monthly, 1)?.dueDate).toBe("2026-02-28");
    expect(recurrenceDates(anchor, monthly, 2)?.dueDate).toBe("2026-03-31");
    expect(
      recurrenceDates(anchor, { ...monthly, interval: 2 }, 1)?.dueDate,
    ).toBe("2026-03-31");
  });
  it("keeps February 29 as the annual anchor across non-leap years", () => {
    const yearly = { unit: "year", interval: 1, advanceDays: 0 } as const;
    expect(recurrenceDates({ dueDate: "2024-02-29" }, yearly, 1)?.dueDate).toBe(
      "2025-02-28",
    );
    expect(recurrenceDates({ dueDate: "2024-02-29" }, yearly, 4)?.dueDate).toBe(
      "2028-02-29",
    );
  });
  it("supports custom day and week intervals and crossing the year boundary", () => {
    expect(
      recurrenceDates(
        { dueDate: "2026-12-30" },
        { unit: "day", interval: 3, advanceDays: 2 },
        1,
      ),
    ).toMatchObject({ dueDate: "2027-01-02", addDate: "2026-12-31" });
    expect(
      recurrenceDates(
        { dueDate: "2026-10-01" },
        { unit: "week", interval: 2, advanceDays: 0 },
        1,
      )?.dueDate,
    ).toBe("2026-10-15");
  });
  it("preserves Japanese deadline time and task duration", () => {
    expect(
      recurrenceDates(
        { dueAt: "2026-09-30T15:30:00Z", startAt: "2026-09-28T16:30:00Z" },
        monthly,
        1,
      ),
    ).toMatchObject({
      dueDate: null,
      dueAt: "2026-10-31T15:30:00.000Z",
      startAt: "2026-10-29T16:30:00.000Z",
      deadlineDay: "2026-11-01",
      addDate: "2026-10-31",
    });
    expect(
      recurrenceDates(
        { dueDate: "2026-01-31", startDate: "2026-01-29" },
        monthly,
        1,
      )?.startDate,
    ).toBe("2026-02-26");
  });
  it("skips expired cycles only at registration/resume and never rewinds the cursor", () => {
    expect(
      nextRecurrenceIndex({ dueDate: "2026-01-31" }, monthly, "2026-10-12"),
    ).toBe(9);
    expect(
      nextRecurrenceIndex({ dueDate: "2026-10-01" }, monthly, "2026-10-12"),
    ).toBe(1);
    expect(
      nextRecurrenceIndex({ dueDate: "2026-10-01" }, monthly, "2026-10-12", 5),
    ).toBe(5);
    expect(
      nextRecurrenceIndex(
        { dueDate: "2026-01-01" },
        { unit: "day", interval: 1, advanceDays: 0 },
        "2026-10-12",
      ),
    ).toBe(284);
  });
  it("requires a deadline for recurrence while preserving ordinary task creation", () => {
    const task = { title: "定例作業" };
    expect(taskFieldsSchema.safeParse(task).success).toBe(true);
    expect(
      taskCreationSchema.safeParse({ ...task, recurrence: monthly }).success,
    ).toBe(false);
    expect(
      taskCreationSchema.safeParse({
        ...task,
        dueDate: "2026-11-01",
        recurrence: monthly,
      }).success,
    ).toBe(true);
    expect(
      taskCreationSchema.safeParse({
        ...task,
        dueDate: "9999-12-31",
        recurrence: monthly,
      }).success,
    ).toBe(false);
  });
  it("rejects malformed rules, dates and unsupported numeric boundaries safely", () => {
    for (const rule of [
      { ...monthly, interval: 0 },
      { ...monthly, interval: 1.5 },
      { ...monthly, advanceDays: -1 },
      { ...monthly, advanceDays: 366 },
      { unit: "year", interval: 2, advanceDays: 0 },
      { ...monthly, interval: 1000 },
    ]) {
      expect(recurrenceRuleSchema.safeParse(rule).success).toBe(false);
      expect(
        recurrenceDates({ dueDate: "2026-11-01" }, rule as typeof monthly, 1),
      ).toBeNull();
    }
    expect(recurrenceDates({ dueDate: "2026-02-30" }, monthly, 1)).toBeNull();
    expect(
      recurrenceDates({ dueDate: "2026-01-01", startAt: "bad" }, monthly, 1),
    ).toBeNull();
    expect(recurrenceDates({ dueDate: "2026-11-01" }, monthly, -1)).toBeNull();
  });
});
