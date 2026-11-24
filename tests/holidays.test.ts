import { describe, expect, it } from "vitest";
import { holidayName, japaneseHolidays } from "../packages/shared/src/holidays";

const days = (year: number) =>
  [...japaneseHolidays(year)].sort().map(([date, name]) => `${date} ${name}`);

describe("Japanese national holidays", () => {
  it("matches the published 2025 and 2026 calendars", () => {
    expect(days(2025)).toEqual([
      "2025-01-01 元日",
      "2025-01-13 成人の日",
      "2025-02-11 建国記念の日",
      "2025-02-23 天皇誕生日",
      "2025-02-24 振替休日",
      "2025-03-20 春分の日",
      "2025-04-29 昭和の日",
      "2025-05-03 憲法記念日",
      "2025-05-04 みどりの日",
      "2025-05-05 こどもの日",
      "2025-05-06 振替休日",
      "2025-07-21 海の日",
      "2025-08-11 山の日",
      "2025-09-15 敬老の日",
      "2025-09-23 秋分の日",
      "2025-10-13 スポーツの日",
      "2025-11-03 文化の日",
      "2025-11-23 勤労感謝の日",
      "2025-11-24 振替休日",
    ]);
    expect(days(2026)).toEqual([
      "2026-01-01 元日",
      "2026-01-12 成人の日",
      "2026-02-11 建国記念の日",
      "2026-02-23 天皇誕生日",
      "2026-03-20 春分の日",
      "2026-04-29 昭和の日",
      "2026-05-03 憲法記念日",
      "2026-05-04 みどりの日",
      "2026-05-05 こどもの日",
      "2026-05-06 振替休日",
      "2026-07-20 海の日",
      "2026-08-11 山の日",
      "2026-09-21 敬老の日",
      "2026-09-22 国民の休日",
      "2026-09-23 秋分の日",
      "2026-10-12 スポーツの日",
      "2026-11-03 文化の日",
      "2026-11-23 勤労感謝の日",
    ]);
  });

  it("handles the Olympic moves, the 2019 enthronement and Sunday substitutes", () => {
    expect(holidayName("2021-07-22")).toBe("海の日");
    expect(holidayName("2021-07-23")).toBe("スポーツの日");
    expect(holidayName("2021-08-08")).toBe("山の日");
    expect(holidayName("2021-08-09")).toBe("振替休日");
    expect(holidayName("2019-04-30")).toBe("国民の休日");
    expect(holidayName("2019-05-01")).toBe("天皇の即位の日");
    expect(holidayName("2027-03-22")).toBe("振替休日");
    expect(holidayName("2026-11-24")).toBeNull();
    expect(holidayName("not-a-date")).toBeNull();
    expect(holidayName("1999-01-01")).toBeNull();
  });
});
