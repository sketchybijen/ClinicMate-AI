/** All appointment times are shown and entered in UK time, whatever the browser's zone. */
export const TZ = "Europe/London";

export interface Appointment {
  id: string; patientId: string; patientName: string; locationId: string; practitionerId: string | null;
  appointmentType: string; startsAt: string; endsAt: string; status: AppointmentStatus; source: string;
  notes: string | null; cancelReason: string | null;
}
export type AppointmentStatus = "scheduled" | "confirmed" | "completed" | "cancelled" | "no_show";
export interface Practitioner { id: string; userId: string | null; displayName: string; kind: string; colour: string; isActive: boolean; locationIds: string[] }
export interface Location { id: string; name: string; isPrimary: boolean; isActive: boolean }
export interface BookingRequest {
  id: string; patientId: string | null; patientName: string | null; service: string | null; preferredDate: string | null;
  preferredTime: string | null; notes: string | null; status: string; createdAt: string;
}

export const STATUS_LABELS: Record<AppointmentStatus, string> = {
  scheduled: "Scheduled", confirmed: "Confirmed", completed: "Completed", cancelled: "Cancelled", no_show: "No-show",
};
export const KIND_LABELS: Record<string, string> = { dentist: "Dentist", hygienist: "Hygienist", therapist: "Therapist", nurse: "Nurse", other: "Other" };

interface Parts { y: number; m: number; d: number; h: number; min: number }

const partsFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});

function ukParts(date: Date): Parts {
  const o: Record<string, number> = {};
  for (const p of partsFormat.formatToParts(date)) if (p.type !== "literal") o[p.type] = Number(p.value);
  return { y: o.year, m: o.month, d: o.day, h: o.hour % 24, min: o.minute };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** "YYYY-MM-DD" of an instant in UK time. */
export function ukDateKey(iso: string | Date): string {
  const p = ukParts(typeof iso === "string" ? new Date(iso) : iso);
  return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
}
/** Minutes after UK midnight. */
export function ukMinutes(iso: string): number {
  const p = ukParts(new Date(iso));
  return p.h * 60 + p.min;
}
/** "HH:MM" of an instant in UK time. */
export function ukTime(iso: string): string {
  const m = ukMinutes(iso);
  return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
}

/** Turn a UK wall-clock date ("YYYY-MM-DD") and time ("HH:MM") into an ISO instant, correct across BST changes. */
export function ukToIso(date: string, time: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const [h, min] = time.split(":").map(Number);
  const wanted = Date.UTC(y, m - 1, d, h, min);
  let guess = wanted;
  for (let i = 0; i < 3; i++) {
    const p = ukParts(new Date(guess));
    const shown = Date.UTC(p.y, p.m - 1, p.d, p.h, p.min);
    const diff = wanted - shown;
    if (diff === 0) break;
    guess += diff;
  }
  return new Date(guess).toISOString();
}

export function addDays(key: string, n: number): string {
  const [y, m, d] = key.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}
/** Monday of the week containing the date key. */
export function mondayOf(key: string): string {
  const [y, m, d] = key.split("-").map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return addDays(key, -((dow + 6) % 7));
}
export const todayKey = () => ukDateKey(new Date());

export function formatDay(key: string, opts: Intl.DateTimeFormatOptions = { weekday: "short", day: "numeric", month: "short" }): string {
  const [y, m, d] = key.split("-").map(Number);
  return new Intl.DateTimeFormat("en-GB", { ...opts, timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, d)));
}
export function formatWhen(iso: string): string {
  return `${formatDay(ukDateKey(iso), { weekday: "short", day: "numeric", month: "short", year: "numeric" })}, ${ukTime(iso)}`;
}

export const addMinutesToTime = (time: string, mins: number) => {
  const [h, m] = time.split(":").map(Number);
  const t = h * 60 + m + mins;
  return `${pad(Math.floor(t / 60) % 24)}:${pad(t % 60)}`;
};
export const durationMinutes = (a: Appointment) => Math.round((Date.parse(a.endsAt) - Date.parse(a.startsAt)) / 60000);
