import { describe, expect, it } from "vitest";
import {
  columnCount,
  isWideScreen,
  parseColumnPreference,
  parseViewColumns,
  viewColumnCount,
  viewColumnOverride,
  withViewColumns,
} from "../apps/native/src/lib/columns";

describe("wide screen columns", () => {
  it("keeps ordinary phones in one column whatever the preference", () => {
    expect(isWideScreen(412)).toBe(false);
    expect(columnCount(360, 2)).toBe(1);
    expect(columnCount(430, 2)).toBe(1);
  });
  it("follows the preference on unfolded foldables and in landscape", () => {
    expect(isWideScreen(600)).toBe(true);
    expect(columnCount(690, 2)).toBe(2);
    expect(columnCount(690, 1)).toBe(1);
    expect(columnCount(915, 2)).toBe(2);
  });
  it("defaults to two columns and ignores unknown stored values", () => {
    expect(parseColumnPreference(null)).toBe(2);
    expect(parseColumnPreference("1")).toBe(1);
    expect(parseColumnPreference("2")).toBe(2);
    expect(parseColumnPreference("3")).toBe(2);
  });
});

describe("per-view columns", () => {
  it("lets a view override the device-wide preference on wide screens", () => {
    const overrides = { a: 1, b: 2 } as const;
    expect(viewColumnCount(690, 2, overrides, "a")).toBe(1);
    expect(viewColumnCount(690, 1, overrides, "b")).toBe(2);
    expect(viewColumnCount(690, 2, overrides, "other")).toBe(2);
    expect(viewColumnCount(690, 1, overrides, "other")).toBe(1);
  });
  it("keeps every view in one column on ordinary phones", () => {
    expect(viewColumnCount(412, 2, { a: 2 }, "a")).toBe(1);
    expect(viewColumnCount(412, 2, {}, "a")).toBe(1);
  });
  it("reads stored overrides and drops anything malformed", () => {
    expect(parseViewColumns(null)).toEqual({});
    expect(parseViewColumns("not json")).toEqual({});
    expect(parseViewColumns("[1,2]")).toEqual({});
    expect(parseViewColumns('{"a":1,"b":2,"c":3,"d":"2"}')).toEqual({
      a: 1,
      b: 2,
    });
  });
  it("sets and clears one view without touching the others", () => {
    expect(withViewColumns({ a: 1 }, "b", 2)).toEqual({ a: 1, b: 2 });
    expect(withViewColumns({ a: 1, b: 2 }, "a", 2)).toEqual({ a: 2, b: 2 });
    expect(withViewColumns({ a: 1, b: 2 }, "a", null)).toEqual({ b: 2 });
  });
  it("treats ids like constructor and __proto__ as ordinary keys", () => {
    expect(viewColumnCount(690, 2, {}, "constructor")).toBe(2);
    expect(viewColumnOverride({}, "toString")).toBeUndefined();
    const stored = parseViewColumns('{"__proto__":1,"constructor":2}');
    expect(viewColumnOverride(stored, "__proto__")).toBe(1);
    expect(viewColumnCount(690, 2, stored, "__proto__")).toBe(1);
    expect(viewColumnCount(690, 1, stored, "constructor")).toBe(2);
    const updated = withViewColumns(stored, "__proto__", null);
    expect(viewColumnOverride(updated, "__proto__")).toBeUndefined();
    expect(viewColumnOverride(updated, "constructor")).toBe(2);
    expect(Object.getPrototypeOf(updated)).toBe(Object.prototype);
  });
});
