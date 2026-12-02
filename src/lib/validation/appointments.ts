import { z } from "zod";

export const APPOINTMENT_TYPES = ["check_up", "hygiene", "consultation", "treatment", "emergency", "follow_up", "other"] as const;
export const APPOINTMENT_STATUSES = ["scheduled", "confirmed", "completed", "cancelled", "no_show"] as const;
export const PRACTITIONER_KINDS = ["dentist", "hygienist", "therapist", "nurse", "other"] as const;

export type AppointmentType = (typeof APPOINTMENT_TYPES)[number];
/**
 * How each stored value is written for a person. The database constrains appointment_type to the
 * list above, so the UI must offer these rather than free text: anything a receptionist would
 * naturally type ("Check-up") is rejected by the schema and the check constraint.
 */
export const APPOINTMENT_TYPE_LABELS: Record<AppointmentType, string> = {
  check_up: "Check-up",
  hygiene: "Hygiene visit",
  consultation: "Consultation",
  treatment: "Treatment",
  emergency: "Emergency",
  follow_up: "Follow-up",
  other: "Other",
};

const dt = z.string().datetime({ offset: true });
const note = z.string().trim().max(500).nullable();

export const appointmentCreateSchema = z.object({
  patientId: z.uuid(),
  locationId: z.uuid(),
  practitionerId: z.uuid().nullable().default(null),
  appointmentType: z.enum(APPOINTMENT_TYPES).default("check_up"),
  startsAt: dt,
  endsAt: dt,
  notes: note.default(null),
  requestId: z.uuid().nullable().default(null),
}).strict().refine((v) => new Date(v.endsAt) > new Date(v.startsAt), { message: "The end must be after the start", path: ["endsAt"] });

// No defaults here: a PATCH only changes what the caller sent.
export const appointmentUpdateSchema = z.object({
  locationId: z.uuid(),
  practitionerId: z.uuid().nullable(),
  appointmentType: z.enum(APPOINTMENT_TYPES),
  startsAt: dt,
  endsAt: dt,
  status: z.enum(APPOINTMENT_STATUSES),
  notes: note,
  cancelReason: z.string().trim().max(200).nullable(),
}).partial().strict();

export const appointmentListQuery = z.object({
  from: dt, to: dt,
  locationId: z.uuid().optional(),
  practitionerId: z.uuid().optional(),
  patientId: z.uuid().optional(),
  status: z.enum(APPOINTMENT_STATUSES).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(300),
}).refine((v) => new Date(v.to) > new Date(v.from) && new Date(v.to).getTime() - new Date(v.from).getTime() <= 62 * 864e5, { message: "Ask for at most 62 days at a time", path: ["to"] });

export const practitionerCreateSchema = z.object({
  displayName: z.string().trim().min(1).max(80),
  kind: z.enum(PRACTITIONER_KINDS).default("dentist"),
  colour: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#2563eb"),
  userId: z.uuid().nullable().default(null),
  /** The locations this practitioner works at. Many-to-many: covering two sites is normal. */
  locationIds: z.array(z.uuid()).max(50).default([]),
}).strict();
export const practitionerUpdateSchema = z.object({
  displayName: z.string().trim().min(1).max(80),
  kind: z.enum(PRACTITIONER_KINDS),
  colour: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  userId: z.uuid().nullable(),
  isActive: z.boolean(),
  /** The full set of locations, not a delta: what is sent replaces what is stored. */
  locationIds: z.array(z.uuid()).max(50),
}).partial().strict();

/**
 * A practitioner's repeating weekly pattern at one location: day, start, end.
 *
 * Breaks, dated exceptions and effective dates are deliberately out of scope for now and are
 * additive when they come (see migration 20261211000025).
 */
export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Weekday = (typeof WEEKDAYS)[number];
export const WEEKDAY_LABELS: Record<Weekday, string> = {
  mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday",
};

/** 24-hour HH:MM, as the diary stores it. Local practice time, not a timestamp. */
const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use 24-hour HH:MM, for example 09:00");

export const workingHoursEntrySchema = z.object({
  locationId: z.uuid(),
  weekday: z.enum(WEEKDAYS),
  startsAt: clockTime,
  endsAt: clockTime,
}).strict().refine((v) => v.endsAt > v.startsAt, { message: "The end must be after the start", path: ["endsAt"] });

/** The whole pattern, replacing whatever is stored. At most a handful of shifts a day. */
export const workingHoursSchema = z.array(workingHoursEntrySchema).max(70);
export type WorkingHoursEntry = z.infer<typeof workingHoursEntrySchema>;

export const requestUpdateSchema = z.object({ status: z.enum(["CONTACTED", "DECLINED", "CANCELLED"]) }).strict();
