import { describe, expect, it } from "vitest";
import {
  calendarSettingsSchema,
  googleTaskEvent,
} from "../packages/shared/src/google-calendar";

const task = {
  id: "task-test",
  title: "会議",
  description: "準備",
  status: "todo" as const,
  startDate: null,
  startAt: null,
  dueDate: "2028-02-29",
  dueAt: null,
};
const event = (changes: Partial<Parameters<typeof googleTaskEvent>[0]> = {}) =>
  googleTaskEvent(
    { ...task, ...changes },
    "開発",
    "owner-test",
    "https://app.example.test",
  );
describe("Google calendar event conversion", () => {
  it("uses an exclusive end for all-day deadlines at leap and month boundaries", () => {
    expect(event()).toMatchObject({
      start: { date: "2028-02-29" },
      end: { date: "2028-03-01" },
    });
    expect(event({ dueDate: "2026-12-31" })).toMatchObject({
      start: { date: "2026-12-31" },
      end: { date: "2027-01-01" },
    });
  });
  it("preserves the complete start-to-end period", () => {
    expect(event({ startDate: "2028-01-28" })).toMatchObject({
      start: { date: "2028-01-28" },
      end: { date: "2028-03-01" },
    });
    expect(event({ startAt: "2028-02-26T16:00:00Z" })).toMatchObject({
      start: { date: "2028-02-27" },
    });
  });
  it("normalizes timed periods and gives a deadline-only event a 30-minute duration", () => {
    expect(
      event({
        dueDate: null,
        startAt: "2026-10-15T09:00:00+09:00",
        dueAt: "2026-10-15T18:00:00+09:00",
      }),
    ).toMatchObject({
      start: { dateTime: "2026-10-15T00:00:00.000Z", timeZone: "Asia/Tokyo" },
      end: { dateTime: "2026-10-15T09:00:00.000Z" },
    });
    expect(
      event({ dueDate: null, dueAt: "2026-10-15T00:00:00Z" }),
    ).toMatchObject({ start: { dateTime: "2026-10-14T23:30:00.000Z" } });
    expect(
      event({
        startDate: "2026-10-14",
        dueDate: null,
        dueAt: "2026-10-15T00:00:00Z",
      }),
    ).toMatchObject({ start: { dateTime: "2026-10-13T15:00:00.000Z" } });
  });
  it("marks completion, escapes HTML descriptions and keeps events private without default reminders", () => {
    const value = event({
      status: "done",
      description: '<script>alert("x")</script> & 内容',
    });
    expect(value.summary).toBe("✓ 会議");
    expect(value.description).toContain("状態：完了");
    expect(value.description).toContain(
      '&lt;script&gt;alert("x")&lt;/script&gt; &amp; 内容',
    );
    expect(value).toMatchObject({
      visibility: "private",
      transparency: "transparent",
      reminders: { useDefault: false },
      extendedProperties: {
        private: { kotosetoTask: "task-test", kotosetoOwner: "owner-test" },
      },
    });
  });
  it("rejects missing deadlines and an all-day endpoint outside Google's supported year range", () => {
    expect(() => event({ dueDate: null })).toThrow("CalendarTaskHasNoDeadline");
    expect(() => event({ dueDate: "9999-12-31" })).toThrow(
      "CalendarTaskDateInvalid",
    );
  });
  it("validates scope, bounded IDs and a strict, deduplicated settings body", () => {
    const base = {
      enabled: true,
      taskScope: "assigned",
      projectIds: [],
      version: 0,
    };
    expect(calendarSettingsSchema.parse(base)).toEqual(base);
    expect(
      calendarSettingsSchema.parse({
        ...base,
        projectIds: ["project-test", "project-test"],
      }).projectIds,
    ).toEqual(["project-test"]);
    for (const invalid of [
      { ...base, taskScope: "projects" },
      { ...base, projectIds: ["https://untrusted.example.test"] },
      { ...base, userId: "another-user" },
      { ...base, version: -1 },
      {
        ...base,
        projectIds: Array.from({ length: 101 }, (_, i) => "project-" + i),
      },
    ])
      expect(calendarSettingsSchema.safeParse(invalid).success).toBe(false);
  });
});
