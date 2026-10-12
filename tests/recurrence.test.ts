import { describe, expect, it } from "vitest";
import {
  nextRecurrenceIndex,
  recurrenceDates,
  recurrenceRegistrationPlan,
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

describe("recurrence registration additions", () => {
  it.each([
    {
      unit: "day",
      interval: 2,
      dueDate: "2026-10-14",
      advanceDays: 7,
      dates: ["2026-10-16", "2026-10-18"],
      next: "2026-10-20",
    },
    {
      unit: "week",
      interval: 1,
      dueDate: "2026-10-19",
      advanceDays: 21,
      dates: ["2026-10-26", "2026-11-02"],
      next: "2026-11-09",
    },
    {
      unit: "month",
      interval: 1,
      dueDate: "2026-10-12",
      advanceDays: 70,
      dates: ["2026-11-12", "2026-12-12"],
      next: "2027-01-12",
    },
    {
      unit: "year",
      interval: 1,
      dueDate: "2026-10-12",
      advanceDays: 365,
      dates: ["2027-10-12"],
      next: "2028-10-12",
    },
  ] as const)(
    "includes all eligible $unit occurrences, including an addition due today",
    ({ dueDate, unit, interval, advanceDays, dates, next }) => {
      const plan = recurrenceRegistrationPlan(
        { dueDate },
        { unit, interval, advanceDays },
        "2026-10-12",
      );
      expect(plan?.due.map((item) => item.deadlineDay)).toEqual(dates);
      expect(plan?.due.map((item) => item.occurrence)).toEqual(
        dates.map((_, index) => index + 1),
      );
      expect(plan?.nextOccurrence).toBe(dates.length + 1);
      expect(plan?.nextDates?.dueDate).toBe(next);
      expect((plan?.nextDates?.addDate ?? "") > "2026-10-12").toBe(true);
    },
  );
  it("waits when an addition date is still in the future, including a leap-year interval", () => {
    expect(
      recurrenceRegistrationPlan(
        { dueDate: "2026-10-14" },
        { unit: "day", interval: 2, advanceDays: 3 },
        "2026-10-12",
      )?.due,
    ).toEqual([]);
    expect(
      recurrenceRegistrationPlan(
        { dueDate: "2027-10-12" },
        { unit: "year", interval: 1, advanceDays: 365 },
        "2027-10-12",
      )?.due,
    ).toEqual([]);
  });
  it("keeps month-end anchors and shifted start dates during immediate additions", () => {
    const plan = recurrenceRegistrationPlan(
      { dueDate: "2026-01-31", startDate: "2026-01-29" },
      { ...monthly, advanceDays: 70 },
      "2026-01-31",
    );
    expect(plan?.due).toMatchObject([
      { dueDate: "2026-02-28", startDate: "2026-02-26" },
      { dueDate: "2026-03-31", startDate: "2026-03-29" },
    ]);
    expect(plan?.nextDates?.dueDate).toBe("2026-04-30");
  });
  it("uses the Japanese deadline day and preserves its time and period", () => {
    const plan = recurrenceRegistrationPlan(
      { dueAt: "2026-10-13T15:30:00Z", startAt: "2026-10-12T15:30:00Z" },
      { unit: "day", interval: 2, advanceDays: 7 },
      "2026-10-12",
    );
    expect(plan?.due).toMatchObject([
      {
        dueAt: "2026-10-15T15:30:00.000Z",
        startAt: "2026-10-14T15:30:00.000Z",
        addDate: "2026-10-09",
      },
      {
        dueAt: "2026-10-17T15:30:00.000Z",
        startAt: "2026-10-16T15:30:00.000Z",
        addDate: "2026-10-11",
      },
    ]);
  });
  it("skips expired repeat deadlines and bounds the maximum registration window", () => {
    const plan = recurrenceRegistrationPlan(
      { dueDate: "2026-10-11" },
      { unit: "day", interval: 1, advanceDays: 365 },
      "2026-10-12",
    );
    expect(plan?.due).toHaveLength(366);
    expect(plan?.due[0]).toMatchObject({
      occurrence: 1,
      deadlineDay: "2026-10-12",
    });
    expect(plan?.due.at(-1)).toMatchObject({
      occurrence: 366,
      deadlineDay: "2027-10-12",
    });
    expect(plan?.nextDates?.addDate).toBe("2026-10-13");
    const expired = recurrenceRegistrationPlan(
      { dueDate: "2026-10-01" },
      { unit: "day", interval: 1, advanceDays: 7 },
      "2026-10-12",
    );
    expect(expired?.due[0]).toMatchObject({
      occurrence: 11,
      deadlineDay: "2026-10-12",
    });
  });
  it("finishes safely at the supported calendar boundary", () => {
    const plan = recurrenceRegistrationPlan(
      { dueDate: "9999-12-29" },
      { unit: "day", interval: 1, advanceDays: 365 },
      "9999-12-30",
    );
    expect(plan?.due.map((item) => item.dueDate)).toEqual([
      "9999-12-30",
      "9999-12-31",
    ]);
    expect(plan?.nextOccurrence).toBe(3);
    expect(plan?.nextDates).toBeNull();
    expect(
      recurrenceRegistrationPlan({ dueDate: "bad" }, monthly, "2026-10-12"),
    ).toBeNull();
    expect(
      recurrenceRegistrationPlan({ dueDate: "2026-10-12" }, monthly, "bad"),
    ).toBeNull();
  });
});
