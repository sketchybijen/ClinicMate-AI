import { z } from "zod";
import { openingHoursSchema, ukPhoneSchema, ukPostcodeSchema } from "./practice";

/**
 * Request validation for the Knowledge Centre (v2). Nothing here accepts an organisation_id,
 * practice_id, status, version or review field from the client: unknown keys are stripped, and the
 * routes derive scope from the signed-in user's session.
 */

/** Text that may be left blank: "" becomes null. */
const text = (max: number) => z.string().trim().max(max, `Keep this under ${max} characters`).transform((v) => (v === "" ? null : v)).nullable();

const nonEmpty = (v: object) => Object.keys(v).length > 0;
const atLeastOne = [nonEmpty, "Provide at least one field to update"] as const;

const dateField = z.union([z.literal(""), z.iso.date("Use a date like 2026-08-31")]).transform((v) => (v === "" ? null : v)).nullable();
const sortOrder = z.number().int().min(0).max(10_000);

/** Effective date must not be after the expiry date. */
const datesInOrder = (v: { effectiveFrom?: string | null; expiresOn?: string | null }) =>
  !v.effectiveFrom || !v.expiresOn || v.effectiveFrom <= v.expiresOn;
const DATES_MESSAGE = { message: "The expiry date must be on or after the effective date", path: ["expiresOn"] };

// --------------------------------------------------------------------------- knowledge items
export const KNOWLEDGE_SCOPES = ["practice", "location", "organisation"] as const;
export const ITEM_SLOT = z.string().trim().regex(/^[a-z][a-z0-9_]{1,49}$/, "Use lower-case letters, digits and underscores (2-50 characters)");

export const itemFields = z.object({
  title: z.string().trim().min(1, "Give this a title").max(300, "Keep the title under 300 characters"),
  body: z.string().trim().min(1, "Enter the details").max(4000, "Keep the details under 4000 characters"),
  /** "Also known as": other words patients use. Helps the assistant find it. */
  keywords: text(300).optional(),
  /** Structured extras for a category (e.g. a clinician's role). Never clinical content. */
  data: z.record(z.string(), z.unknown()).refine((v) => JSON.stringify(v).length <= 4000, "That is too much structured data").optional(),
  effectiveFrom: dateField.optional(),
  expiresOn: dateField.optional(),
  /** Immediate safety switch: false hides the item from the assistant straight away. */
  aiVisible: z.boolean().optional(),
  sortOrder: sortOrder.optional(),
});

export const itemCreateSchema = itemFields.extend({
  scope: z.enum(KNOWLEDGE_SCOPES),
  locationId: z.uuid().optional(),
  category: z.string().trim().regex(/^[a-z_]{2,40}$/, "Choose a category"),
  /** A named single-value item such as cancellation_policy. A narrower scope with the same slot overrides a broader one. */
  slot: ITEM_SLOT.optional(),
  overridesItemId: z.uuid().optional(),
}).refine(datesInOrder, DATES_MESSAGE).superRefine((v, ctx) => {
  if (v.scope === "location" && !v.locationId) ctx.addIssue({ code: "custom", path: ["locationId"], message: "Choose which location this applies to" });
  if (v.scope !== "location" && v.locationId) ctx.addIssue({ code: "custom", path: ["locationId"], message: "Only location items name a location" });
});

export const itemPatchSchema = itemFields.partial().refine(...atLeastOne).refine(datesInOrder, DATES_MESSAGE);

// --------------------------------------------------------------------------- services
export const serviceFields = z.object({
  name: z.string().trim().min(1, "Give the service a name").max(120, "Keep the name under 120 characters"),
  category: text(60).optional(),
  description: text(1000).optional(),
  /** Price in minor units (pence). null = no price listed; the assistant will say it does not have one. */
  priceCents: z.number().int("Price must be a whole number of pence").min(0, "Price cannot be negative").max(1_000_000, "Price is too high").nullable().optional(),
  priceIsFrom: z.boolean().optional(),
  durationMinutes: z.number().int().min(5, "Duration must be at least 5 minutes").max(600, "Duration must be 10 hours or less").nullable().optional(),
  additionalInfo: text(1000).optional(),
  keywords: text(300).optional(),
  isActive: z.boolean().optional(),
  sortOrder: sortOrder.optional(),
  effectiveFrom: dateField.optional(),
  expiresOn: dateField.optional(),
  aiVisible: z.boolean().optional(),
});
export const serviceCreateSchema = serviceFields.extend({
  /** A price for one location only. */
  locationId: z.uuid().optional(),
  overridesServiceId: z.uuid().optional(),
}).refine(datesInOrder, DATES_MESSAGE);
export const servicePatchSchema = serviceFields.partial().refine(...atLeastOne).refine(datesInOrder, DATES_MESSAGE);

// --------------------------------------------------------------------------- locations
export const locationDetailFields = z.object({
  addressLine1: z.string().trim().min(1, "Enter the first line of the address").max(120),
  addressLine2: text(120),
  city: z.string().trim().min(1, "Enter the town or city").max(80),
  postcode: ukPostcodeSchema,
  phone: ukPhoneSchema,
  email: z.union([z.literal(""), z.email("Enter a valid email address")]).transform((v) => (v === "" ? null : v)).nullable(),
  website: text(200),
  openingHours: openingHoursSchema,
}).partial();

export const locationCreateSchema = locationDetailFields.extend({ name: z.string().trim().min(1, "Give the location a name").max(120) });
export const locationPatchSchema = locationDetailFields.extend({
  name: z.string().trim().min(1, "Give the location a name").max(120),
  isActive: z.boolean(),
}).partial().refine(...atLeastOne);

/** The practice name is knowledge too: drafted here, published with everything else. */
export const businessNameSchema = z.object({ name: z.string().trim().min(1, "Enter the practice name").max(120) });

// --------------------------------------------------------------------------- publishing
export const PUBLISH_SCOPES = ["practice", "organisation"] as const;
export const publishSchema = z.object({
  note: z.string().trim().max(300, "Keep the note under 300 characters").transform((v) => v || undefined).optional(),
  scope: z.enum(PUBLISH_SCOPES).default("practice"),
});
export const discardSchema = z.object({ scope: z.enum(PUBLISH_SCOPES).default("practice") });
export const restoreSchema = z.object({ versionNo: z.number().int().min(1) });

// --------------------------------------------------------------------------- test-your-AI request
export const testChatSchema = z.object({
  messages: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().trim().min(1).max(1000) })).min(1).max(20),
  collected: z.record(z.string(), z.unknown()).optional(),
  /** Include unpublished changes, to try them before publishing. */
  preview: z.boolean().optional(),
}).refine((v) => v.messages.at(-1)?.role === "user", "The last message must be from the patient");
