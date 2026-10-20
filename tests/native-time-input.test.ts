import { expect, it } from "vitest";
import {
  deadlineFields,
  deadlineTimeInput,
} from "../apps/native/src/lib/deadline-input";
import {
  formatTimeInput,
  normalizeTimeInput,
  timeParts,
} from "../apps/native/src/lib/time-input";

it("inserts the colon while digits are typed", () => {
  expect(formatTimeInput("1")).toBe("1");
  expect(formatTimeInput("18")).toBe("18");
  expect(formatTimeInput("183")).toBe("18:3");
  expect(formatTimeInput("1830")).toBe("18:30");
  expect(formatTimeInput("18:30")).toBe("18:30");
  expect(formatTimeInput("18:")).toBe("18:");
  expect(formatTimeInput("abc")).toBe("");
  expect(formatTimeInput("18:305")).toBe("18:30");
});

it("completes hand-typed values and rejects impossible times", () => {
  expect(normalizeTimeInput("9")).toBe("09:00");
  expect(normalizeTimeInput("9:5")).toBe("09:05");
  expect(normalizeTimeInput("18:30")).toBe("18:30");
  expect(normalizeTimeInput("24:00")).toBe("");
  expect(normalizeTimeInput("12:60")).toBe("");
  expect(normalizeTimeInput("")).toBe("");
  expect(timeParts("07:15")).toEqual({ hour: 7, minute: 15 });
  expect(timeParts("")).toEqual({ hour: 9, minute: 0 });
});

it("builds a deadline from a partially typed time instead of rejecting it", () => {
  expect(deadlineFields(null, "2026-10-24", "9")).toEqual({
    dueDate: null,
    dueAt: "2026-10-24T00:00:00.000Z",
  });
  expect(deadlineFields(null, "2026-10-24", "25:00")).toBeNull();
  expect(deadlineFields(null, "2026-10-24", "")).toEqual({
    dueDate: "2026-10-24",
    dueAt: null,
  });
  const saved = { dueDate: null, dueAt: "2026-10-24T09:30:00.000Z" };
  expect(deadlineTimeInput(saved)).toBe("18:30");
  expect(deadlineFields(saved, "2026-10-24", "18:30")).toEqual(saved);
});
