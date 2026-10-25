export type ColumnPreference = 1 | 2;

// Android's "medium" window class starts at 600dp: an unfolded Galaxy Z Fold
// or a phone turned sideways. Ordinary phones held upright stay below it.
export const WIDE_SCREEN_MIN_WIDTH = 600;
export const COLUMN_PREFERENCE_KEY = "kotoseto.columns";
export const DEFAULT_COLUMN_PREFERENCE: ColumnPreference = 2;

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
