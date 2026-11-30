/**
 * Date and time helpers for appointment requests. All dates are plain "YYYY-MM-DD" strings in the
 * practice's timezone (no Date objects crossing timezones), so "tomorrow" means the practice's tomorrow.
 */
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

export function todayInTimezone(now: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  } catch {
    return now.toISOString().slice(0, 10); // unknown timezone name: fall back to UTC
  }
}

const toUtc = (iso: string) => { const [y, m, d] = iso.split("-").map(Number); return Date.UTC(y, m - 1, d); };
const fromUtc = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function addDays(iso: string, days: number): string { return fromUtc(toUtc(iso) + days * 86_400_000); }
export function weekdayOf(iso: string): number { return new Date(toUtc(iso)).getUTCDay(); }

export function isValidIsoDate(s: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** A requested date must be real, not in the past, and within a year. */
export function isAcceptableRequestDate(iso: string, today: string): boolean {
  return isValidIsoDate(iso) && iso >= today && iso <= addDays(today, 366);
}

const cap = (w: string) => w[0].toUpperCase() + w.slice(1);

/** "Friday 12 June 2026". Built by hand because Intl's punctuation differs between Node versions. */
export function formatDateLong(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return `${cap(WEEKDAYS[weekdayOf(iso)])} ${d} ${cap(MONTHS[m - 1])} ${y}`;
}

const nextOccurrence = (today: string, weekday: number) => {
  let diff = (weekday - weekdayOf(today) + 7) % 7;
  if (diff === 0) diff = 7; // a bare weekday name means the next one, not today
  return addDays(today, diff);
};

const pad = (n: number) => String(n).padStart(2, "0");

/** Best-effort natural-language date reader (used by the offline mock engine). Returns null when unsure. */
export function parseRequestedDate(text: string, today: string): string | null {
  const t = text.toLowerCase();

  const iso = t.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (iso) return isAcceptableRequestDate(iso[0], today) ? iso[0] : null;

  if (/\bday after tomorrow\b/.test(t)) return addDays(today, 2);
  if (/\btomorrow\b/.test(t)) return addDays(today, 1);
  if (/\btoday\b/.test(t)) return today;

  const todayYear = Number(today.slice(0, 4));
  const resolve = (day: number, month: number, year?: number): string | null => {
    const tryYear = (y: number) => { const s = `${y}-${pad(month)}-${pad(day)}`; return isValidIsoDate(s) ? s : null; };
    if (year) { const s = tryYear(year); return s && isAcceptableRequestDate(s, today) ? s : null; }
    for (const y of [todayYear, todayYear + 1]) { const s = tryYear(y); if (s && s >= today) return isAcceptableRequestDate(s, today) ? s : null; }
    return null;
  };

  // "12 march", "12th of march 2027"
  const monthNames = MONTHS.map((m) => m.slice(0, 3)).join("|");
  const dmy = t.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${monthNames})[a-z]*\\.?(?:\\s+(\\d{4}))?\\b`));
  if (dmy) return resolve(Number(dmy[1]), MONTHS.findIndex((m) => m.startsWith(dmy[2])) + 1, dmy[3] ? Number(dmy[3]) : undefined);
  // "march 12"
  const mdy = t.match(new RegExp(`\\b(${monthNames})[a-z]*\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?\\b`));
  if (mdy) return resolve(Number(mdy[2]), MONTHS.findIndex((m) => m.startsWith(mdy[1])) + 1, mdy[3] ? Number(mdy[3]) : undefined);
  // UK style 12/03 or 12/03/2026
  const slash = t.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
  if (slash) {
    const year = slash[3] ? (slash[3].length === 2 ? 2000 + Number(slash[3]) : Number(slash[3])) : undefined;
    return resolve(Number(slash[1]), Number(slash[2]), year);
  }

  // Weekday names ("friday", "next tuesday", "on sat")
  for (let i = 0; i < 7; i++) {
    const name = WEEKDAYS[i];
    if (new RegExp(`\\b(${name}|${name.slice(0, 3)}${i === 2 ? "|tues" : i === 4 ? "|thurs" : ""})\\b`).test(t)) return nextOccurrence(today, i);
  }
  return null;
}

/** Reads a time of day. Returns "HH:MM", or "morning" / "afternoon" / "evening", or null when unsure. */
export function parseRequestedTime(text: string): string | null {
  const t = text.toLowerCase();

  const withMinutes = t.match(/\b(\d{1,2})[:.](\d{2})\s*(am|pm)?\b/);
  if (withMinutes && (withMinutes[3] || withMinutes[0].includes(":"))) {
    let h = Number(withMinutes[1]); const m = Number(withMinutes[2]);
    if (withMinutes[3] === "pm" && h < 12) h += 12;
    if (withMinutes[3] === "am" && h === 12) h = 0;
    if (h <= 23 && m <= 59) return `${pad(h)}:${pad(m)}`;
  }
  const hourOnly = t.match(/\b(\d{1,2})\s*(am|pm)\b/);
  if (hourOnly) {
    let h = Number(hourOnly[1]);
    if (h < 1 || h > 12) return null;
    if (hourOnly[2] === "pm" && h < 12) h += 12;
    if (hourOnly[2] === "am" && h === 12) h = 0;
    return `${pad(h)}:00`;
  }
  if (/\bnoon\b|\bmidday\b/.test(t)) return "12:00";
  const part = t.match(/\b(morning|afternoon|evening)\b/);
  return part ? part[1] : null;
}

/** Normalises a model-supplied time. Accepts HH:MM, or a short plain-text preference. */
export function normalizeTimeValue(raw: string): string | null {
  const v = raw.trim();
  const hm = v.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (hm) return `${pad(Number(hm[1]))}:${hm[2]}`;
  const parsed = parseRequestedTime(v);
  if (parsed) return parsed;
  return /^[a-z0-9 :.\-]{3,40}$/i.test(v) && !/[<>{}]/.test(v) ? v : null;
}
