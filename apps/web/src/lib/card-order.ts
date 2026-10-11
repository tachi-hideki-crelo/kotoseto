// Replace only the visible slots, preserving tasks hidden by page/view filters.
export function mergeCardOrder(previous: string[], visible: string[]) {
  const allowed = new Set(visible);
  const seen = new Set<string>();
  const base = [...previous, ...visible].filter((id) => {
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  let index = 0;
  const merged = base.map((id) => (allowed.has(id) ? visible[index++] : id));
  const hiddenBudget = 2000 - visible.length;
  let hidden = 0;
  return merged.filter((id) => allowed.has(id) || hidden++ < hiddenBudget);
}
