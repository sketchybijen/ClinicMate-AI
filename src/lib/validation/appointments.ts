import { z } from "zod";

export const APPOINTMENT_TYPES = ["check_up", "hygiene", "consultation", "treatment", "emergency", "follow_up", "other"] as const;
export const APPOINTMENT_STATUSES = ["scheduled", "confirmed", "completed", "cancelled", "no_show"] as const;
export const PRACTITIONER_KINDS = ["dentist", "hygienist", "therapist", "nurse", "other"] as const;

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
}).strict();
export const practitionerUpdateSchema = z.object({
  displayName: z.string().trim().min(1).max(80),
  kind: z.enum(PRACTITIONER_KINDS),
  colour: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  userId: z.uuid().nullable(),
  isActive: z.boolean(),
}).partial().strict();

export const requestUpdateSchema = z.object({ status: z.enum(["CONTACTED", "DECLINED", "CANCELLED"]) }).strict();
