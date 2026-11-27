/**
 * Prices are typed in pounds ("35", "35.50", "£35") and stored as whole pence. Done with string
 * arithmetic, not floating point, so 19.99 never becomes 1998.9999.
 */
export function poundsToCents(input: string): { ok: true; cents: number | null } | { ok: false; message: string } {
  const cleaned = input.trim().replace(/^[£$€]\s*/, "").replace(/,/g, "");
  if (input.trim() === "") return { ok: true, cents: null };         // blank = no price listed
  if (cleaned === "") return { ok: false, message: "Enter a price like 35 or 35.50" };   // a lone currency symbol is a typo, not "no price"
  const m = cleaned.match(/^(\d{1,6})(?:\.(\d{1,2}))?$/);
  if (!m) return { ok: false, message: "Enter a price like 35 or 35.50" };
  return { ok: true, cents: Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0") || "0") };
}

export function centsToPounds(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return "";
  return cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2);
}
