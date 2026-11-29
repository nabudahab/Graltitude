// "m:ss" or "h:mm:ss"; minutes may exceed 59 in the short form.
export function parseDuration(text: string) {
  const parts = text.trim().split(":");
  if (parts.length < 2 || parts.length > 3 || !parts.every((p) => /^\d+$/.test(p))) return null;
  const [s, m, h = 0] = parts.reverse().map(Number);
  if (s > 59 || (parts.length === 3 && m > 59)) return null;
  const total = h * 3600 + m * 60 + s;
  return total > 0 ? total : null;
}
export function formatDuration(seconds: number) {
  const s = Math.round(seconds);
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
}
