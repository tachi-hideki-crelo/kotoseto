// Japanese national holidays (国民の祝日), computed from the rules of the
// holiday law rather than fetched, so calendars work offline. Covers 2000-2099:
// the fixed dates, the "Happy Monday" days, the equinoxes (by the usual
// astronomical approximation), substitute holidays (振替休日) and days between
// two holidays (国民の休日). Changes the law makes later need an update here.

export const HOLIDAY_FIRST_YEAR = 2000;
export const HOLIDAY_LAST_YEAR = 2099;

const cache = new Map<number, ReadonlyMap<string, string>>();

function iso(year: number, month: number, day: number) {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}
function weekday(year: number, month: number, day: number) {
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}
// The nth Monday (1-based) of a month.
function nthMonday(year: number, month: number, nth: number) {
  const first = weekday(year, month, 1);
  return 1 + ((8 - first) % 7) + (nth - 1) * 7;
}
function addDays(date: string, days: number) {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
}
function vernalEquinox(year: number) {
  return Math.floor(
    20.8431 + 0.242194 * (year - 1980) - Math.floor((year - 1980) / 4),
  );
}
function autumnalEquinox(year: number) {
  return Math.floor(
    23.2488 + 0.242194 * (year - 1980) - Math.floor((year - 1980) / 4),
  );
}

function computeHolidays(year: number): ReadonlyMap<string, string> {
  const days = new Map<string, string>();
  if (year < HOLIDAY_FIRST_YEAR || year > HOLIDAY_LAST_YEAR) return days;
  const add = (month: number, day: number, name: string) =>
    days.set(iso(year, month, day), name);
  add(1, 1, "元日");
  add(1, nthMonday(year, 1, 2), "成人の日");
  add(2, 11, "建国記念の日");
  if (year >= 2020) add(2, 23, "天皇誕生日");
  add(3, vernalEquinox(year), "春分の日");
  add(4, 29, year >= 2007 ? "昭和の日" : "みどりの日");
  add(5, 3, "憲法記念日");
  if (year >= 2007) add(5, 4, "みどりの日");
  add(5, 5, "こどもの日");
  // The Tokyo Olympics moved these three in 2020 and 2021.
  if (year === 2020) {
    add(7, 23, "海の日");
    add(7, 24, "スポーツの日");
    add(8, 10, "山の日");
  } else if (year === 2021) {
    add(7, 22, "海の日");
    add(7, 23, "スポーツの日");
    add(8, 8, "山の日");
  } else {
    add(7, year >= 2003 ? nthMonday(year, 7, 3) : 20, "海の日");
    if (year >= 2016) add(8, 11, "山の日");
    add(10, nthMonday(year, 10, 2), year >= 2020 ? "スポーツの日" : "体育の日");
  }
  add(9, year >= 2003 ? nthMonday(year, 9, 3) : 15, "敬老の日");
  add(9, autumnalEquinox(year), "秋分の日");
  add(11, 3, "文化の日");
  add(11, 23, "勤労感謝の日");
  if (year <= 2018) add(12, 23, "天皇誕生日");
  if (year === 2019) {
    add(5, 1, "天皇の即位の日");
    add(10, 22, "即位礼正殿の儀");
  }
  // A day between two holidays is a holiday too (国民の休日), e.g. 2019-04-30.
  for (const date of [...days.keys()].sort()) {
    const between = addDays(date, 1);
    if (
      days.has(addDays(date, 2)) &&
      !days.has(between) &&
      new Date(`${between}T00:00:00Z`).getUTCDay() !== 0
    )
      days.set(between, "国民の休日");
  }
  // A holiday on a Sunday moves to the next day that is not a holiday.
  for (const date of [...days.keys()].sort()) {
    if (new Date(`${date}T00:00:00Z`).getUTCDay() !== 0) continue;
    let next = addDays(date, 1);
    while (days.has(next)) next = addDays(next, 1);
    if (next.startsWith(String(year))) days.set(next, "振替休日");
  }
  return days;
}

// All holidays of a year, by "YYYY-MM-DD".
export function japaneseHolidays(year: number): ReadonlyMap<string, string> {
  let days = cache.get(year);
  if (!days) {
    days = computeHolidays(year);
    cache.set(year, days);
  }
  return days;
}

// The holiday name for a "YYYY-MM-DD" date, or null on an ordinary day.
export function holidayName(date: string): string | null {
  const year = Number(date.slice(0, 4));
  if (!Number.isInteger(year)) return null;
  return japaneseHolidays(year).get(date) ?? null;
}
