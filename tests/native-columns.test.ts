import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  columnCount,
  isWideScreen,
  parseColumnPreference,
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
  it("offers the setting only on wide screens", () => {
    const settings = readFileSync("apps/native/src/app/settings.tsx", "utf8");
    expect(settings).toMatch(/\{wide && \(\s*<SettingsRow\s+icon="columns"/);
  });
});
