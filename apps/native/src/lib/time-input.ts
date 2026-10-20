// Typing "1830" or "9" yields "18:30" / "9" while editing, so ":" never has to be typed.
export function formatTimeInput(raw: string): string {
  const digits = raw.replace(/\D/g, "").slice(0, 4);
  if (digits.length <= 2 && !raw.includes(":")) return digits;
  if (raw.includes(":")) {
    const [hour = "", minute = ""] = raw.split(":");
    return `${hour.replace(/\D/g, "").slice(0, 2)}:${minute.replace(/\D/g, "").slice(0, 2)}`;
  }
  return `${digits.slice(0, 2)}:${digits.slice(2)}`;
}

// Completes a hand-typed value ("9" → "09:00", "9:5" → "09:05"); "" when unusable.
export function normalizeTimeInput(raw: string): string {
  const value = raw.trim();
  if (!value) return "";
  const match = /^(\d{1,2})(?::(\d{0,2}))?$/.exec(value);
  if (!match) return "";
  const hour = Number(match[1]);
  const minute = match[2] ? Number(match[2]) : 0;
  if (hour > 23 || minute > 59) return "";
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

export function timeParts(value: string): { hour: number; minute: number } {
  const normalized = normalizeTimeInput(value);
  if (!normalized) return { hour: 9, minute: 0 };
  return {
    hour: Number(normalized.slice(0, 2)),
    minute: Number(normalized.slice(3)),
  };
}
