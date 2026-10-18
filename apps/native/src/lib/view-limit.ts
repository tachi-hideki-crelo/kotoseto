// ビュー内に最初に表示するタスク数。続きは「さらに表示」で同じビューの中に広げる。
export const COLLAPSED_LIMIT = 4;
const EXPANDED_STEP = 40;

export function nextLimit(limit: number): number {
  return limit <= COLLAPSED_LIMIT ? EXPANDED_STEP : limit + EXPANDED_STEP;
}

export function remainingCount(total: number, limit: number): number {
  return Math.max(0, total - limit);
}

export function isExpanded(limit: number): boolean {
  return limit > COLLAPSED_LIMIT;
}
