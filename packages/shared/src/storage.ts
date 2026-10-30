const MIB = 1024 * 1024;
const GIB = 1024 * MIB;

function trimmed(value: number, digits: number) {
  return value.toFixed(digits).replace(/\.0+$/, "");
}

export function formatStorageBytes(bytes: number): string {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (safe >= GIB || Math.round(safe / MIB) >= 1024)
    return `${trimmed(safe / GIB, 1)}GB`;
  const mib = safe / MIB;
  return `${trimmed(mib, mib < 10 ? 1 : 0)}MB`;
}
