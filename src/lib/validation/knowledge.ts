import { z } from "zod";
import { openingHoursSchema } from "./practice";
import { ukPhoneSchema, ukPostcodeSchema } from "./practice";

/** Text that may be left blank: "" becomes null. */
const text = (max: number) => z.string().trim().max(max, `Keep this under ${max} characters`).transform((v) => (v === "" ? null : v)).nullable();

const nonEmpty = (v: object) => Object.keys(v).length > 0;
const atLeastOne = [nonEmpty, "Provide at least one field to update"] as const;

// --------------------------------------------------------------------------- services
export const serviceFields = z.object({
  name: z.string().trim().min(1, "Give the service a name").max(120, "Keep the name under 120 characters"),
  category: text(60).optional(),
  description: text(1000).optional(),
  /** Price in minor units (pence). null = no price listed; the AI will say it does not have one. */
  priceCents: z.number().int("Price must be a whole number of pence").min(0, "Price cannot be negative").max(1_000_000, "Price is too high").nullable().optional(),
  priceIsFrom: z.boolean().optional(),
  durationMinutes: z.number().int().min(5, "Duration must be at least 5 minutes").max(600, "Duration must be 10 hours or less").nullable().optional(),
  additionalInfo: text(1000).optional(),
  /** "Also known as": other words patients use. Helps the AI recognise the service. */
  keywords: text(300).optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(10_000).optional(),
});
export const serviceCreateSchema = serviceFields;
export const servicePatchSchema = serviceFields.partial().refine(...atLeastOne);

// --------------------------------------------------------------------------- FAQs
export const faqFields = z.object({
  question: z.string().trim().min(1, "Enter the question").max(300, "Keep the question under 300 characters"),
  answer: z.string().trim().min(1, "Enter the answer").max(2000, "Keep the answer under 2000 characters"),
  keywords: text(300).optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(10_000).optional(),
});
export const faqCreateSchema = faqFields;
export const faqPatchSchema = faqFields.partial().refine(...atLeastOne);

// --------------------------------------------------------------------------- custom information
export const ENTRY_KINDS = ["info", "promotion", "instruction"] as const;
export const entryFields = z.object({
  kind: z.enum(ENTRY_KINDS),
  title: z.string().trim().min(1, "Give this a title").max(150, "Keep the title under 150 characters"),
  body: z.string().trim().min(1, "Enter the details").max(2000, "Keep the details under 2000 characters"),
  keywords: text(300).optional(),
  expiresOn: z.union([z.literal(""), z.iso.date("Use a date like 2026-08-31")]).transform((v) => (v === "" ? null : v)).nullable().optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(10_000).optional(),
});
export const entryCreateSchema = entryFields;
export const entryPatchSchema = entryFields.partial().refine(...atLeastOne);

// --------------------------------------------------------------------------- business information and policies
export const businessFields = z.object({
  name: z.string().trim().min(1, "Enter the practice name").max(120),
  addressLine1: z.string().trim().min(1, "Enter the first line of the address").max(120),
  addressLine2: text(120),
  city: z.string().trim().min(1, "Enter the town or city").max(80),
  postcode: ukPostcodeSchema,
  phone: ukPhoneSchema,
  email: z.union([z.literal(""), z.email("Enter a valid email address")]).transform((v) => (v === "" ? null : v)).nullable(),
  website: text(200),
  openingHours: openingHoursSchema,
  parkingDirections: text(2000),
});
export const businessPatchSchema = businessFields.partial();

export const policyFields = z.object({
  cancellationPolicy: text(2000),
  depositPolicy: text(2000),
  lateArrivalPolicy: text(2000),
  refundPolicy: text(2000),
  paymentMethods: text(1000),
  appointmentPreparation: text(2000),
  bookingInstructions: text(2000),
  greetingMessage: text(500),
});
export const policiesPatchSchema = policyFields.partial();

export const knowledgePatchSchema = z.object({ business: businessPatchSchema.optional(), policies: policiesPatchSchema.optional() })
  .refine((v) => Object.keys(v.business ?? {}).length + Object.keys(v.policies ?? {}).length > 0, "Provide at least one field to update");

// --------------------------------------------------------------------------- test-your-AI request
export const testChatSchema = z.object({
  messages: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().trim().min(1).max(1000) })).min(1).max(20),
  collected: z.record(z.string(), z.unknown()).optional(),
  /** Include unpublished changes, to try them before publishing. */
  preview: z.boolean().optional(),
}).refine((v) => v.messages.at(-1)?.role === "user", "The last message must be from the customer");
