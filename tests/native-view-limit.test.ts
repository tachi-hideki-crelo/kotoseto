import { describe, expect, it } from "vitest";
import {
  COLLAPSED_LIMIT,
  isExpanded,
  nextLimit,
  remainingCount,
} from "../apps/native/src/lib/view-limit";

describe("mobile view task limit", () => {
  it("shows four tasks first and expands in steps", () => {
    expect(COLLAPSED_LIMIT).toBe(4);
    expect(isExpanded(COLLAPSED_LIMIT)).toBe(false);
    expect(nextLimit(COLLAPSED_LIMIT)).toBe(40);
    expect(isExpanded(40)).toBe(true);
    expect(nextLimit(40)).toBe(80);
  });
  it("counts only the tasks that are still hidden", () => {
    expect(remainingCount(10, COLLAPSED_LIMIT)).toBe(6);
    expect(remainingCount(4, COLLAPSED_LIMIT)).toBe(0);
    expect(remainingCount(2, COLLAPSED_LIMIT)).toBe(0);
    expect(remainingCount(100, 40)).toBe(60);
  });
});
