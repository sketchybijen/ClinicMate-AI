import { z } from "zod";
import { MAX_NOTES_TEMPLATE_LENGTH } from "@/lib/appointments/notes-template";
import { normalizeUkPhone, normalizeUkPostcode } from "./uk";

export const DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use 24-hour HH:MM");

const dayHours = z.union([
  z.object({ closed: z.literal(true) }),
  z.object({ open: time, close: time }).refine((h) => h.open < h.close, "Closing time must be after opening time"),
]);

/** { mon: {open:"09:00", close:"17:30"}, sun: {closed:true}, ... } — days may be omitted. */
export const openingHoursSchema = z.partialRecord(z.enum(DAYS), dayHours);

export type OpeningHours = z.infer<typeof openingHoursSchema>;

const optionalText = (max: number) =>
  z.string().trim().max(max).transform((v) => (v === "" ? null : v)).nullable().optional();

/** UK postcode: format-checked and normalised to "SW1A 1AA". Existence is checked server-side in the route. */
export const ukPostcodeSchema = z
  .string()
  .trim()
  .transform((v, ctx) => {
    const pc = normalizeUkPostcode(v);
    if (!pc) ctx.addIssue({ code: "custom", message: "Enter a valid UK postcode, e.g. SW1A 1AA" });
    return pc ?? z.NEVER;
  });

/** UK landline or mobile, stored as E.164 (+44...). Blank becomes null. */
export const ukPhoneSchema = z
  .string()
  .trim()
  .transform((v, ctx) => {
    if (v === "") return null;
    const phone = normalizeUkPhone(v);
    if (!phone) ctx.addIssue({ code: "custom", message: "Enter a valid UK phone number, e.g. 020 7946 0958 or 07912 345678" });
    return phone ?? z.NEVER;
  })
  .nullable();

/**
 * Onboarding creates the organisation (the group), its first practice and that practice's first
 * (primary) location in one step. A single independent practice leaves organisationName blank and the
 * organisation takes the practice's name; groups can add more practices and locations afterwards.
 */
export const onboardingPracticeSchema = z.object({
  organisationName: optionalText(120),
  practiceName: z.string().trim().min(1, "Practice name is required").max(120),
  addressLine1: z.string().trim().min(1, "Address line 1 is required").max(120),
  addressLine2: optionalText(120),
  city: z.string().trim().min(1, "Town or city is required").max(80),
  postcode: ukPostcodeSchema,
  phone: ukPhoneSchema.optional(),
  openingHours: openingHoursSchema.default({}),
  ownerName: z.string().trim().min(1, "Your name is required").max(120),
});
export type OnboardingPracticeInput = z.infer<typeof onboardingPracticeSchema>;

/** Data for adding a non-primary location to an existing practice. */
export const locationSchema = z.object({
  name: z.string().trim().min(1, "Location name is required").max(120),
  addressLine1: z.string().trim().min(1, "Address line 1 is required").max(120),
  addressLine2: optionalText(120),
  city: z.string().trim().min(1, "Town or city is required").max(80),
  postcode: ukPostcodeSchema,
  phone: ukPhoneSchema.optional(),
  openingHours: openingHoursSchema.default({}),
});
export type LocationInput = z.infer<typeof locationSchema>;

/**
 * Practice fields that are NOT knowledge shown to patients and may be edited directly.
 * Name, address, contact details, opening hours and parking are knowledge: edit them in the
 * Knowledge Centre (draft, then publish), see lib/validation/knowledge.ts.
 */
export const practiceUpdateSchema = z
  .object({
    timezone: z.string().min(1).max(60),
    currency: z.string().length(3).toUpperCase(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Provide at least one field to update");

/**
 * Settings that are NOT knowledge shown to patients. Policies, booking instructions and the greeting
 * live in the Knowledge Centre (draft, then publish).
 */
export const settingsUpdateSchema = z
  .object({
    aiEnabled: z.boolean(),
    notificationEmails: z.array(z.email()).max(10),
    notifyOnHandoff: z.boolean(),
    notifyOnAppointmentRequest: z.boolean(),
    dataRetentionDays: z.number().int().min(30).max(3650),
    /**
     * The practice's appointment notes template. null resets it to the built-in default; an empty
     * string is a deliberate "no template". See src/lib/appointments/notes-template.ts.
     */
    appointmentNotesTemplate: z.string().max(MAX_NOTES_TEMPLATE_LENGTH).nullable(),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Provide at least one field to update");
