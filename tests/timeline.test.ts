import { describe, expect, it } from "vitest";
import {
  deadlineFields,
  deadlineInput,
  deadlineTimeInput,
} from "../apps/native/src/lib/deadline-input";
import {
  DEFAULT_LAYOUT,
  filterTasks,
  taskFieldsSchema,
  timelineDays,
  timelineRange,
  timelineSpan,
  viewSchema,
} from "../packages/shared/src/index";

const period = { startDate: null, startAt: null, dueDate: null, dueAt: null };
describe("task start and deadline validation", () => {
  it("accepts optional starts and validates both date and exact time ordering in Japan", () => {
    expect(taskFieldsSchema.safeParse({ title: "Legacy" }).success).toBe(true);
    for (const fields of [
      { startDate: "2028-02-29", dueDate: "2028-03-01" },
      { startDate: "2028-02-29", dueAt: "2028-02-28T15:00:00Z" },
      { startAt: "2028-02-29T14:59:59Z", dueDate: "2028-02-29" },
      { startAt: "2028-02-28T15:00:00Z", dueAt: "2028-02-29T00:00:00+09:00" },
      { startDate: "2028-02-29" },
    ])
      expect(
        taskFieldsSchema.safeParse({ title: "Valid", ...period, ...fields })
          .success,
      ).toBe(true);
    for (const fields of [
      { startDate: "2026-02-29" },
      { startDate: "2026-10-12", dueDate: "2026-10-11" },
      { startAt: "2026-10-11T01:00:01Z", dueAt: "2026-10-11T01:00:00Z" },
      { startDate: "2026-10-12", dueAt: "2026-10-11T14:59:59Z" },
      { startAt: "2026-10-11T15:00:00Z", dueDate: "2026-10-11" },
      { startDate: "2026-10-11", startAt: "2026-10-11T01:00:00Z" },
    ])
      expect(
        taskFieldsSchema.safeParse({ title: "Invalid", ...period, ...fields })
          .success,
      ).toBe(false);
    expect(
      taskFieldsSchema.safeParse({ title: "Incomplete", startDate: null })
        .success,
    ).toBe(false);
  });
  it("retains unchanged timestamp precision when choosing start dates on native", () => {
    const start = { dueDate: null, dueAt: "2026-10-10T15:20:30.500Z" };
    expect(deadlineInput(start)).toBe("2026-10-11");
    expect(deadlineTimeInput(start)).toBe("00:20");
    expect(deadlineFields(start, "2026-10-11", "00:20")).toEqual(start);
    expect(deadlineFields(start, "2026-10-12", "00:20")).toEqual({
      dueDate: null,
      dueAt: "2026-10-11T15:20:00.000Z",
    });
  });
});
describe("timeline dates and bars", () => {
  it("builds finite months including leap years and year transitions", () => {
    expect(timelineDays("2028-02")).toHaveLength(29);
    expect(timelineDays("2026-02")).toHaveLength(28);
    expect(timelineDays("2026-12").at(-1)).toBe("2026-12-31");
    expect(timelineDays("2027-01")[0]).toBe("2027-01-01");
    expect(timelineDays("2026-13")).toEqual([]);
  });
  it("falls back to the supplied date, and leaves undated tasks outside the grid", () => {
    expect(timelineRange(period)).toBeNull();
    expect(timelineRange({ ...period, startDate: "2026-10-11" })).toEqual({
      start: "2026-10-11",
      end: "2026-10-11",
    });
    expect(timelineRange({ ...period, dueAt: "2026-10-10T15:00:00Z" })).toEqual(
      { start: "2026-10-11", end: "2026-10-11" },
    );
  });
  it("clips periods that cross months and includes both end dates", () => {
    const dates = timelineDays("2027-01");
    expect(
      timelineSpan(
        { ...period, startDate: "2026-12-30", dueDate: "2027-01-04" },
        dates,
      ),
    ).toMatchObject({
      offset: 0,
      length: 4,
      continuesBefore: true,
      continuesAfter: false,
    });
    expect(
      timelineSpan(
        { ...period, startDate: "2027-01-29", dueDate: "2027-02-02" },
        dates,
      ),
    ).toMatchObject({
      offset: 28,
      length: 3,
      continuesBefore: false,
      continuesAfter: true,
    });
    expect(
      timelineSpan(
        {
          ...period,
          startAt: "2026-12-31T15:00:00Z",
          dueAt: "2027-01-01T14:59:59Z",
        },
        dates,
      ),
    ).toMatchObject({ offset: 0, length: 1 });
    expect(
      timelineSpan({ ...period, dueDate: "2027-02-01" }, dates),
    ).toBeNull();
    expect(timelineSpan(period, dates)).toBeNull();
  });
  it("accepts a timeline view with the same filters as existing views", () => {
    const view = {
      ...DEFAULT_LAYOUT.views[0],
      type: "timeline",
      projectIds: ["project-web"],
      statuses: ["in_progress"],
    };
    expect(viewSchema.safeParse(view).success).toBe(true);
    const task = {
      ...taskFieldsSchema.parse({
        title: "Period",
        ...period,
        startDate: "2026-10-10",
        dueDate: "2026-10-15",
      }),
      id: "timeline-test",
      projectId: "project-web",
      status: "in_progress" as const,
      version: 1,
      sourceMessageId: null,
      createdAt: "2026-10-10T00:00:00Z",
      updatedAt: "2026-10-10T00:00:00Z",
      completedAt: null,
    };
    expect(
      filterTasks(
        [task, { ...task, id: "other", projectId: "project-private" }],
        viewSchema.parse(view),
        "demo-owner",
      ),
    ).toEqual([task]);
  });
});
