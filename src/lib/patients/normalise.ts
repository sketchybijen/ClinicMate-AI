/**
 * Normalisation shared by matching, search and import. Pure functions, no I/O.
 *
 * normalisePhone() is the TypeScript twin of the SQL function public.normalise_phone(); both are
 * tested against ONE table (tests/helpers/phone-cases.ts) so they cannot drift apart.
 */

/** Digits with country code and no '+': "07912 345678" -> "447912345678". null when there are no digits. */
export function normalisePhone(input: string | null | undefined): string | null {
  const raw = (input ?? "").trim();
  const digits = raw.replace(/[^0-9]/g, "");
  if (digits === "") return null;
  if (digits.startsWith("00")) return digits.slice(2);
  if (digits.startsWith("440")) return "44" + digits.slice(3);               // +44 (0)7912 ...
  if (raw.startsWith("+")) return digits;
  if (digits.startsWith("0") && digits.length >= 10 && digits.length <= 11) return "44" + digits.slice(1);
  return digits;
}

export function normaliseEmail(input: string | null | undefined): string | null {
  const v = (input ?? "").trim().toLowerCase();
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) ? v : null;
}

/** Lower case, accents removed, only letters, spaces, hyphens and apostrophes kept. */
export function normaliseName(input: string | null | undefined): string {
  return (input ?? "")
    .normalize("NFD").replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z\s'-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** For comparing surnames: "O'Neil", "O Neil" and "Oneil" are the same; "Smith-Jones" equals "Smith Jones". */
export function nameKey(input: string | null | undefined): string {
  return normaliseName(input).replace(/[\s'-]/g, "");
}

/** Edit distance (insert, delete, substitute). Small inputs only. */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/** Display name for lists and the profile header. */
export function displayName(p: { firstName?: string | null; lastName?: string | null; name?: string | null; waId?: string | null }): string {
  const structured = [p.firstName, p.lastName].filter(Boolean).join(" ").trim();
  return structured || p.name?.trim() || (p.waId ? `+${p.waId}` : "Unnamed");
}
