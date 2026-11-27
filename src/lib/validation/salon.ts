import { z } from "zod";
import { normalizeUkPhone, normalizeUkPostcode } from "./uk";

export const SALON_CATEGORIES = ["nails", "lashes_brows", "hair", "beauty", "other"] as const;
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

export const onboardingSalonSchema = z.object({
  name: z.string().trim().min(1, "Salon name is required").max(120),
  category: z.enum(SALON_CATEGORIES),
  addressLine1: z.string().trim().min(1, "Address line 1 is required").max(120),
  addressLine2: optionalText(120),
  city: z.string().trim().min(1, "Town or city is required").max(80),
  postcode: ukPostcodeSchema,
  phone: ukPhoneSchema.optional(),
  openingHours: openingHoursSchema.default({}),
  ownerName: z.string().trim().min(1, "Owner name is required").max(120),
});
export type OnboardingSalonInput = z.infer<typeof onboardingSalonSchema>;

export const salonUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    category: z.enum(SALON_CATEGORIES),
    addressLine1: z.string().trim().min(1).max(120),
    addressLine2: optionalText(120),
    city: z.string().trim().min(1).max(80),
    postcode: ukPostcodeSchema,
    phone: ukPhoneSchema,
    email: z.union([z.literal(""), z.email()]).transform((v) => (v === "" ? null : v)).nullable(),
    website: optionalText(200),
    timezone: z.string().min(1).max(60),
    currency: z.string().length(3).toUpperCase(),
    openingHours: openingHoursSchema,
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Provide at least one field to update");

export const settingsUpdateSchema = z
  .object({
    aiEnabled: z.boolean(),
    greetingMessage: optionalText(500),
    cancellationPolicy: optionalText(2000),
    depositPolicy: optionalText(2000),
    bookingInstructions: optionalText(2000),
    notificationEmails: z.array(z.email()).max(10),
    notifyOnHandoff: z.boolean(),
    notifyOnAppointmentRequest: z.boolean(),
    dataRetentionDays: z.number().int().min(30).max(3650),
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Provide at least one field to update");
