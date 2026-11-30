import { z } from "zod";
import { itemFields, serviceFields } from "@/lib/validation/knowledge";
import { openingHoursSchema } from "@/lib/validation/practice";
import { normalizeUkPhone, normalizeUkPostcode } from "@/lib/validation/uk";

/**
 * Pre-publish checks. Errors BLOCK publishing; warnings are shown but do not.
 * (The database independently re-checks every column on publish, so this is for friendly messages,
 * not the only line of defence.) Pure: the caller supplies the EFFECTIVE values (live with pending
 * edits laid over them), so what is checked is exactly what would go live.
 */
export interface Issue { level: "error" | "warning"; section: "practice" | "location" | "service" | "item"; id?: string; label: string; message: string }

export interface EffectiveItem {
  id: string; title: string; body: string; keywords: string | null; category: string; aiHandling: "answer" | "quote_only";
  effectiveFrom: string | null; expiresOn: string | null; status: "draft" | "published"; practiceId: string | null;
  clinicallyReviewedOn: string | null;
  /** True when the pending edit changes the wording (which resets a clinician's review at publish). */
  wordingChanged: boolean;
}
export interface EffectiveService {
  id: string; name: string; category: string | null; description: string | null; priceCents: number | null; priceIsFrom: boolean;
  durationMinutes: number | null; additionalInfo: string | null; keywords: string | null; isActive: boolean; sortOrder: number;
  effectiveFrom: string | null; expiresOn: string | null;
}
export interface EffectiveLocation {
  id: string; name: string; isPrimary: boolean; isActive: boolean; addressLine1: string | null; city: string | null; postcode: string | null;
  phone: string | null; email: string | null; openingHours: unknown;
}
export interface EffectiveKnowledge {
  scope: "practice" | "organisation";
  practiceName: string | null;
  locations: EffectiveLocation[];
  items: EffectiveItem[];
  services: EffectiveService[];
  /** Known category keys. */
  categories: string[];
}

const fieldMessages = (err: z.ZodError) => err.issues.map((i) => i.message);
const addDays = (iso: string, days: number) => new Date(new Date(`${iso}T00:00:00Z`).getTime() + days * 86_400_000).toISOString().slice(0, 10);
export const EXPIRY_WARNING_DAYS = 14;

export function validateKnowledge(k: EffectiveKnowledge, today: string = new Date().toISOString().slice(0, 10)): { errors: Issue[]; warnings: Issue[]; canPublish: boolean } {
  const issues: Issue[] = [];
  const add = (level: Issue["level"], section: Issue["section"], label: string, message: string, id?: string) => issues.push({ level, section, label, message, id });
  const soon = addDays(today, EXPIRY_WARNING_DAYS);

  if (k.scope === "practice") {
    // Practice name
    if (!k.practiceName?.trim()) add("error", "practice", "Practice name", "Enter the practice name.");

    // Locations
    const active = k.locations.filter((l) => l.isActive);
    for (const l of k.locations) {
      const hours = openingHoursSchema.safeParse(l.openingHours ?? {});
      if (!hours.success) add("error", "location", l.name, `Opening hours: ${hours.error.issues[0]?.message ?? "not valid"}.`, l.id);
      else if (l.isActive && Object.keys(hours.data).length === 0) add("warning", "location", l.name, "No opening hours are set, so the assistant cannot answer questions about them.", l.id);
      const hasAddress = Boolean(l.addressLine1 && l.city && l.postcode);
      if (!hasAddress) {
        add(l.isPrimary ? "error" : "warning", "location", l.name, l.isPrimary ? "The main location needs an address (first line, town or city and postcode)." : "The address is incomplete, so the assistant cannot tell patients where this location is.", l.id);
      }
      if (l.postcode && !normalizeUkPostcode(l.postcode)) add("error", "location", l.name, "The postcode is not a valid UK postcode.", l.id);
      if (l.phone && !normalizeUkPhone(l.phone)) add("error", "location", l.name, "The phone number is not a valid UK number.", l.id);
      if (l.email && !z.email().safeParse(l.email).success) add("error", "location", l.name, "The email address is not valid.", l.id);
    }
    if (active.length === 0) add("warning", "location", "Locations", "No location is switched on.");

    // Services
    const offered = k.services.filter((s) => s.isActive);
    if (offered.length === 0) add("warning", "service", "Services", "No services are switched on, so the assistant has nothing to quote or take a request for.");
    const seen = new Set<string>();
    for (const s of k.services) {
      const r = serviceFields.safeParse({
        name: s.name, category: s.category ?? "", description: s.description ?? "", priceCents: s.priceCents, priceIsFrom: s.priceIsFrom,
        durationMinutes: s.durationMinutes, additionalInfo: s.additionalInfo ?? "", keywords: s.keywords ?? "", isActive: s.isActive,
        sortOrder: s.sortOrder, effectiveFrom: s.effectiveFrom ?? "", expiresOn: s.expiresOn ?? "",
      });
      if (!r.success) for (const m of fieldMessages(r.error)) add("error", "service", s.name || "Service", m, s.id);
      if (s.effectiveFrom && s.expiresOn && s.effectiveFrom > s.expiresOn) add("error", "service", s.name, "The expiry date must be on or after the effective date.", s.id);
      if (s.isActive && s.priceCents === null) add("warning", "service", s.name, "No price is listed. The assistant will tell patients it does not have a price.", s.id);
      if (s.isActive && s.expiresOn && s.expiresOn >= today && s.expiresOn <= soon) add("warning", "service", s.name, `Expires on ${s.expiresOn}, after which the assistant stops using it.`, s.id);
      if (s.isActive && s.expiresOn && s.expiresOn < today) add("warning", "service", s.name, "This has expired, so the assistant will not use it.", s.id);
      const key = s.name.trim().toLowerCase();
      if (s.isActive && key) { if (seen.has(key)) add("warning", "service", s.name, "Another active service has the same name, which can confuse patients and the assistant.", s.id); seen.add(key); }
    }
  }

  // Knowledge items
  const known = new Set(k.categories);
  for (const i of k.items) {
    const r = itemFields.safeParse({ title: i.title, body: i.body, keywords: i.keywords ?? "", effectiveFrom: i.effectiveFrom ?? "", expiresOn: i.expiresOn ?? "" });
    if (!r.success) for (const m of fieldMessages(r.error)) add("error", "item", i.title || "Knowledge item", m, i.id);
    if (!known.has(i.category)) add("error", "item", i.title, `Unknown category "${i.category}".`, i.id);
    if (i.effectiveFrom && i.expiresOn && i.effectiveFrom > i.expiresOn) add("error", "item", i.title, "The expiry date must be on or after the effective date.", i.id);
    if (i.expiresOn && i.expiresOn < today) add("warning", "item", i.title, "This has expired, so the assistant will not use it.", i.id);
    else if (i.expiresOn && i.expiresOn <= soon) add("warning", "item", i.title, `Expires on ${i.expiresOn}, after which the assistant stops using it.`, i.id);
    if (i.aiHandling === "quote_only" && (!i.clinicallyReviewedOn || i.wordingChanged)) {
      add("warning", "item", i.title, "Clinical wording: the assistant will not use this until a clinician has reviewed it after publishing.", i.id);
    }
    if (i.category === "faqs" && i.body.trim().length > 0 && i.body.trim().length < 8) add("warning", "item", i.title, "This answer is very short. Is it complete?", i.id);
  }
  if (k.scope === "practice" && !k.items.some((i) => i.category === "faqs")) {
    add("warning", "item", "FAQs", "There are no FAQs yet. They are the quickest way to help the assistant answer common questions.");
  }

  const errors = issues.filter((i) => i.level === "error");
  return { errors, warnings: issues.filter((i) => i.level === "warning"), canPublish: errors.length === 0 };
}
