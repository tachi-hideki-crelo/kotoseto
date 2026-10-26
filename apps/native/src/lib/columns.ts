export type ColumnPreference = 1 | 2;

// Android's "medium" window class starts at 600dp: an unfolded Galaxy Z Fold
// or a phone turned sideways. Ordinary phones held upright stay below it.
export const WIDE_SCREEN_MIN_WIDTH = 600;
export const COLUMN_PREFERENCE_KEY = "kotoseto.columns";
export const DEFAULT_COLUMN_PREFERENCE: ColumnPreference = 2;
// Per-view width overrides, keyed by view id. A view without an entry follows
// the device-wide preference.
export type ViewColumns = Record<string, ColumnPreference>;
export const VIEW_COLUMNS_KEY = "kotoseto.viewColumns";

export function isWideScreen(width: number) {
  return width >= WIDE_SCREEN_MIN_WIDTH;
}
export function parseColumnPreference(raw: string | null): ColumnPreference {
  return raw === "1" ? 1 : raw === "2" ? 2 : DEFAULT_COLUMN_PREFERENCE;
}
// The preference only applies on wide screens; narrow phones always get one column.
export function columnCount(
  width: number,
  preference: ColumnPreference,
): ColumnPreference {
  return isWideScreen(width) ? preference : 1;
}
export function parseViewColumns(raw: string | null): ViewColumns {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      return {};
    const result: ViewColumns = {};
    // defineProperty keeps ids such as "__proto__" as plain own keys.
    for (const [id, value] of Object.entries(parsed))
      if (value === 1 || value === 2)
        Object.defineProperty(result, id, {
          value,
          enumerable: true,
          writable: true,
          configurable: true,
        });
    return result;
  } catch {
    return {};
  }
}
// Only own keys count: an id like "constructor" must not read inherited members.
export function viewColumnOverride(
  overrides: ViewColumns,
  viewId: string,
): ColumnPreference | undefined {
  return Object.hasOwn(overrides, viewId) ? overrides[viewId] : undefined;
}
// A view spans the full width (1) or half of it (2) on wide screens.
export function viewColumnCount(
  width: number,
  preference: ColumnPreference,
  overrides: ViewColumns,
  viewId: string,
): ColumnPreference {
  return columnCount(
    width,
    viewColumnOverride(overrides, viewId) ?? preference,
  );
}
export function withViewColumns(
  overrides: ViewColumns,
  viewId: string,
  value: ColumnPreference | null,
): ViewColumns {
  const { [viewId]: _removed, ...rest } = overrides;
  return value === null ? rest : { ...rest, [viewId]: value };
}
