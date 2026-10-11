import { describe, expect, it } from "vitest";
import { calendarDeadline } from "../apps/web/src/lib/calendar-deadline";

const empty = { startDate: null, startAt: null, dueDate: null, dueAt: null };
describe("cross-view calendar deadlines", () => {
  it("sets an unscheduled deadline and changes only the end of a date range", () => {
    expect(calendarDeadline(empty, "2026-10-12")).toEqual({
      dueDate: "2026-10-12",
      dueAt: null,
    });
    expect(
      calendarDeadline(
        { ...empty, startDate: "2026-10-10", dueDate: "2026-10-20" },
        "2026-10-14",
      ),
    ).toEqual({ dueDate: "2026-10-14", dueAt: null });
  });
  it("preserves Tokyo deadline time including seconds across month/year/leap boundaries", () => {
    expect(
      calendarDeadline(
        { ...empty, dueAt: "2026-12-31T15:30:45.123Z" },
        "2028-02-29",
      ),
    ).toEqual({ dueDate: null, dueAt: "2028-02-28T15:30:45.123Z" });
    expect(
      calendarDeadline(
        { ...empty, dueAt: "2026-10-10T23:15:00-04:00" },
        "2026-10-20",
      ),
    ).toEqual({ dueDate: null, dueAt: "2026-10-20T03:15:00.000Z" });
  });
  it("rejects an end before the start, including an earlier time on the same day", () => {
    expect(
      calendarDeadline({ ...empty, startDate: "2026-10-10" }, "2026-10-09"),
    ).toBeNull();
    expect(
      calendarDeadline(
        { ...empty, startAt: "2026-10-10T14:59:59Z" },
        "2026-10-10",
      ),
    ).toEqual({ dueDate: "2026-10-10", dueAt: null });
    expect(
      calendarDeadline(
        {
          ...empty,
          startAt: "2026-10-10T08:00:00Z",
          dueAt: "2026-10-11T07:00:00Z",
        },
        "2026-10-10",
      ),
    ).toBeNull();
    expect(
      calendarDeadline(
        {
          ...empty,
          startAt: "2026-10-10T07:00:00Z",
          dueAt: "2026-10-11T07:00:00Z",
        },
        "2026-10-10",
      ),
    ).not.toBeNull();
  });
  it.each([
    "2026-02-29",
    "2026-13-01",
    "2026-10-32",
    "2026-1-01",
    "2026-10-12T00:00:00Z",
  ])("rejects an invalid day: %s", (day) => {
    expect(calendarDeadline(empty, day)).toBeNull();
  });
});
