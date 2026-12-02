import { z } from "zod";
import { parsePhoneNumberFromString } from "libphonenumber-js/max";
import { normaliseEmail } from "@/lib/patients/normalise";

/**
 * Request validation for the patient CRM. Names and free text are trimmed and length-limited; phone
 * numbers (any country: patients are not all UK residents) become E.164; blank optional strings
 * become null. Nothing here accepts a practice_id, organisation_id, role or source from the client.
 */

const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);
const text = (max: number) => z.preprocess(blankToNull, z.string().trim().max(max).nullable());
const name = (max = 80) => z.preprocess(blankToNull, z.string().trim().min(1).max(max).nullable());

/** Any valid phone number, UK numbers in any common spelling; stored as E.164 (+44...). */
export const phoneValue = z.string().trim().transform((v, ctx) => {
  const parsed = parsePhoneNumberFromString(v, "GB");
  if (!parsed || !parsed.isValid()) {
    ctx.addIssue({ code: "custom", message: "Enter a valid phone number, e.g. 07912 345678 or +44 7912 345678" });
    return z.NEVER;
  }
  return parsed.number;
});
const optionalPhone = z.preprocess(blankToNull, phoneValue.nullable());

export const emailValue = z.string().trim().transform((v, ctx) => {
  const e = normaliseEmail(v);
  if (!e) { ctx.addIssue({ code: "custom", message: "Enter a valid email address" }); return z.NEVER; }
  return e;
});
const optionalEmail = z.preprocess(blankToNull, emailValue.nullable());

const isoDate = z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD").refine((v) => {
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v && v >= "1900-01-01" && v <= new Date().toISOString().slice(0, 10);
}, "Enter a real date of birth between 1900 and today");
export const dateOfBirth = z.preprocess(blankToNull, isoDate.nullable());

export const PATIENT_STATUSES = ["enquiry", "active", "inactive", "archived"] as const;

export const patientCreateSchema = z.object({
  firstName: name().optional(), lastName: name().optional(), preferredName: name().optional(),
  dateOfBirth: dateOfBirth.optional(),
  mobile: optionalPhone.optional(), phone: optionalPhone.optional(), email: optionalEmail.optional(),
  status: z.enum(["enquiry", "active"]).default("active"),
  /** The person has seen the possible duplicates and wants to create a new record anyway. */
  confirmNotDuplicate: z.boolean().default(false),
}).refine((v) => v.firstName || v.lastName, { message: "Enter a first name or a last name", path: ["firstName"] });
export type PatientCreateInput = z.infer<typeof patientCreateSchema>;

export const patientUpdateSchema = z.object({
  firstName: name(), lastName: name(), preferredName: name(),
  dateOfBirth,
  status: z.enum(PATIENT_STATUSES),
}).partial().refine((v) => Object.keys(v).length > 0, "Provide at least one field to update");

export const CONTACT_KINDS = ["mobile", "phone", "email"] as const;
export const contactCreateSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("mobile"), value: phoneValue, isPrimary: z.boolean().default(false), label: text(40).optional() }),
  z.object({ kind: z.literal("phone"), value: phoneValue, isPrimary: z.boolean().default(false), label: text(40).optional() }),
  z.object({ kind: z.literal("email"), value: emailValue, isPrimary: z.boolean().default(false), label: text(40).optional() }),
]);
export const contactUpdateSchema = z.object({
  value: z.string().trim().min(3).max(200), isPrimary: z.boolean(), label: text(40),
}).partial().refine((v) => Object.keys(v).length > 0, "Provide at least one field to update");

export const preferencesSchema = z.object({
  preferredChannel: z.enum(["whatsapp", "email", "phone", "sms"]).nullable(),
  preferredLanguage: text(40),
  preferredLocationId: z.uuid().nullable(),
  /** Administrative only. The form warns: no clinical or health information. */
  contactNotes: text(500),
}).partial().refine((v) => Object.keys(v).length > 0, "Provide at least one field to update");

export const CONSENT_PURPOSES = ["all_messages", "service_messages", "reminders", "marketing", "recall"] as const;
export const CONSENT_CHANNELS = ["whatsapp", "email", "sms", "phone", "all"] as const;
/** Sources staff may record. stop_keyword and system are written only by the server. */
export const CONSENT_USER_SOURCES = ["patient_message", "signed_form", "online_form", "verbal_recorded", "email_reply", "staff_recorded"] as const;
export const consentRecordSchema = z.object({
  purpose: z.enum(CONSENT_PURPOSES),
  channel: z.enum(CONSENT_CHANNELS),
  status: z.enum(["granted", "withdrawn"]),
  source: z.enum(CONSENT_USER_SOURCES),
  evidence: z.preprocess(blankToNull, z.string().trim().max(500).nullable()).optional(),
}).superRefine((v, ctx) => {
  if ((v.purpose === "all_messages") !== (v.channel === "all")) {
    ctx.addIssue({ code: "custom", path: ["channel"], message: "\"All messages\" applies to every channel, and only to \"All messages\"" });
  }
  if (v.status === "granted") {
    if (v.source === "staff_recorded") ctx.addIssue({ code: "custom", path: ["source"], message: "Consent must come from the patient: choose how they agreed" });
    if (!v.evidence || v.evidence.length < 3) ctx.addIssue({ code: "custom", path: ["evidence"], message: "Write down how and when the patient agreed" });
  }
});

export const LEAD_STATUSES = ["new", "contacted", "awaiting_patient", "booked", "lost", "closed"] as const;
export const LEAD_SOURCES = ["whatsapp", "phone", "walk_in", "website", "referral", "manual", "other"] as const;
export const leadCreateSchema = z.object({
  interest: text(200).optional(), source: z.enum(LEAD_SOURCES).default("manual"),
  locationId: z.uuid().nullable().optional(), assignedTo: z.uuid().nullable().optional(),
});
export const leadUpdateSchema = z.object({
  status: z.enum(LEAD_STATUSES), interest: text(200), assignedTo: z.uuid().nullable(), locationId: z.uuid().nullable(),
}).partial().refine((v) => Object.keys(v).length > 0, "Provide at least one field to update");
export const activityCreateSchema = z.object({
  kind: z.enum(["note", "call", "message"]),
  /** Administrative notes only: no clinical information. */
  body: z.string().trim().min(1, "Write a note").max(1000),
});

/**
 * Every kind the database allows, now offered to staff (UI/UX backlog 7.1). Kinds the automation
 * engine also writes are included on purpose; what distinguishes a staff task from an automatic
 * one is `origin`, which the server derives, not the kind.
 */
export const TASK_KINDS = [
  "manual", "unanswered_enquiry", "treatment_follow_up", "recall", "cancellation_follow_up",
  "appointment_request", "handover", "new_lead", "awaiting_patient", "other",
] as const;
export type TaskKind = (typeof TASK_KINDS)[number];
export const TASK_KIND_LABELS: Record<TaskKind, string> = {
  manual: "General task",
  unanswered_enquiry: "Unanswered enquiry",
  treatment_follow_up: "Treatment follow-up",
  recall: "Recall",
  cancellation_follow_up: "Cancellation follow-up",
  appointment_request: "Appointment request",
  handover: "Handover",
  new_lead: "New enquiry",
  awaiting_patient: "Waiting on the patient",
  other: "Other",
};

export const TASK_ORIGINS = ["staff", "automation"] as const;
export const TASK_ORIGIN_LABELS: Record<(typeof TASK_ORIGINS)[number], string> = {
  staff: "Created by a person",
  automation: "Created automatically",
};
export const TASK_PRIORITIES = ["low", "normal", "high"] as const;
export const TASK_STATUSES = ["open", "done", "cancelled"] as const;
const isoDateTime = z.preprocess(blankToNull, z.iso.datetime({ offset: true }).nullable());
export const taskCreateSchema = z.object({
  patientId: z.uuid().nullable().optional(), leadId: z.uuid().nullable().optional(),
  title: z.string().trim().min(1, "Give the task a title").max(200),
  description: text(1000).optional(),
  kind: z.enum(TASK_KINDS).default("manual"), priority: z.enum(TASK_PRIORITIES).default("normal"),
  dueAt: isoDateTime.optional(),
  /** A staff user who signs in. */
  assignedTo: z.uuid().nullable().optional(),
  /** A practitioner, who need not have a login. Separate from assignedTo on purpose (7.2). */
  assignedPractitionerId: z.uuid().nullable().optional(),
});
export const taskUpdateSchema = z.object({
  title: z.string().trim().min(1).max(200), description: text(1000), priority: z.enum(TASK_PRIORITIES),
  status: z.enum(TASK_STATUSES), dueAt: isoDateTime, assignedTo: z.uuid().nullable(),
  assignedPractitionerId: z.uuid().nullable(),
}).partial().refine((v) => Object.keys(v).length > 0, "Provide at least one field to update");

export const eraseSchema = z.object({
  reason: z.enum(["patient_request", "retention_expired", "duplicate", "other"]),
  /** Must be true: erasure is permanent. */
  confirm: z.literal(true, { error: "Confirm that you want to permanently erase this patient" }),
});

export const reviewResolveSchema = z.object({
  action: z.enum(["link", "create", "dismiss"]),
  patientId: z.uuid().optional(),
}).refine((v) => v.action !== "link" || v.patientId, { message: "Choose which patient to link to", path: ["patientId"] });

/** Query strings: ?q=&status=&limit=&offset= */
const limit = (def: number) => z.coerce.number().int().min(1).max(100).default(def);
const offset = z.coerce.number().int().min(0).max(100000).default(0);
export const patientListQuery = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum(PATIENT_STATUSES).optional(),
  limit: limit(25), offset,
});
export const taskListQuery = z.object({
  status: z.enum(["open", "done", "cancelled", "all"]).default("open"),
  assignedTo: z.union([z.literal("me"), z.literal("unassigned"), z.uuid()]).optional(),
  patientId: z.uuid().optional(),
  limit: limit(50), offset,
});
export const timelineQuery = z.object({ limit: limit(50), offset });
export const auditQuery = z.object({
  entityType: z.string().trim().max(60).optional(),
  entityId: z.uuid().optional(),
  action: z.string().trim().max(80).optional(),
  limit: limit(50), offset,
});
