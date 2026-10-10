export function validDateOnly(value: string): boolean {
  if (!/^\d{4}-(0[1-9]|1[0-2])-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

export function shiftCalendarMonth(month: string, amount: number): string {
  if (!validDateOnly(`${month}-01`) || !Number.isInteger(amount)) return month;
  const date = new Date(`${month}-01T00:00:00Z`);
  date.setUTCMonth(date.getUTCMonth() + amount);
  const year = date.getUTCFullYear();
  if (year < 1 || year > 9999) return month;
  return date.toISOString().slice(0, 7);
}

export function calendarDateGrid(month: string): string[] {
  if (!validDateOnly(`${month}-01`)) return [];
  const first = new Date(`${month}-01T00:00:00Z`);
  first.setUTCDate(1 - ((first.getUTCDay() + 6) % 7));
  return Array.from({ length: 42 }, (_, index) => {
    const date = new Date(first);
    date.setUTCDate(first.getUTCDate() + index);
    return date.toISOString().slice(0, 10);
  });
}
