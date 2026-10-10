import { describe, expect, it } from "vitest";
import { deadlineFields } from "../apps/native/src/lib/deadline-input";
import {
  calendarDateGrid,
  shiftCalendarMonth,
  validDateOnly,
} from "../packages/shared/src/index";

describe("date selection across web and native", () => {
  it("renders Monday-first dates including leap day and adjacent months", () => {
    const dates = calendarDateGrid("2028-02");
    expect(dates).toHaveLength(42);
    expect(dates[0]).toBe("2028-01-31");
    expect(dates[29]).toBe("2028-02-29");
    expect(dates[41]).toBe("2028-03-12");
    expect(new Set(dates).size).toBe(42);
    expect(dates.every(validDateOnly)).toBe(true);
  });
  it("changes months across year boundaries without drifting from month-end", () => {
    expect(shiftCalendarMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftCalendarMonth("2027-01", -1)).toBe("2026-12");
    expect(shiftCalendarMonth("2028-03", -1)).toBe("2028-02");
    expect(calendarDateGrid("2028-13")).toEqual([]);
    expect(validDateOnly("2026-02-29")).toBe(false);
    expect(validDateOnly("2028-02-29")).toBe(true);
  });
  it("applies calendar dates without changing an existing Japan-time deadline", () => {
    expect(deadlineFields(null, "2028-02-29", "")).toEqual({
      dueDate: "2028-02-29",
      dueAt: null,
    });
    expect(deadlineFields(null, "2028-02-29", "09:30")).toEqual({
      dueDate: null,
      dueAt: "2028-02-29T00:30:00.000Z",
    });
  });
});
