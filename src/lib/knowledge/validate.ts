import { z } from "zod";
import { businessFields, entryFields, faqFields, serviceFields } from "@/lib/validation/knowledge";
import { openingHoursSchema } from "@/lib/validation/practice";

/**
 * Pre-publish checks. Errors BLOCK publishing; warnings are shown but do not.
 * (The database independently re-checks every column on publish, so this is for friendly messages,
 * not the only line of defence.)
 */
export interface Issue { level: "error" | "warning"; section: "business" | "policies" | "service" | "faq" | "entry"; id?: string; label: string; message: string }

export interface EffectiveKnowledge {
  business: { name: string | null; address_line1: string | null; city: string | null; postcode: string | null; phone: string | null; email: string | null; website: string | null; opening_hours: unknown; parking_directions?: string | null };
  services: { id: string; name: string; category: string | null; description: string | null; price_cents: number | null; price_is_from: boolean; duration_minutes: number | null; additional_info: string | null; keywords: string | null; is_active: boolean; sort_order: number }[];
  faqs: { id: string; question: string; answer: string; keywords: string | null; is_active: boolean; sort_order: number }[];
  entries: { id: string; kind: string; title: string; body: string; keywords: string | null; expires_on: string | null; is_active: boolean; sort_order: number }[];
}

const fieldMessages = (err: z.ZodError) => err.issues.map((i) => i.message);

export function validateKnowledge(k: EffectiveKnowledge, today: string = new Date().toISOString().slice(0, 10)): { errors: Issue[]; warnings: Issue[]; canPublish: boolean } {
  const issues: Issue[] = [];
  const add = (level: Issue["level"], section: Issue["section"], label: string, message: string, id?: string) => issues.push({ level, section, label, message, id });

  // Business information
  const b = k.business;
  if (!b.name?.trim()) add("error", "business", "Practice name", "Enter the practice name.");
  const hours = openingHoursSchema.safeParse(b.opening_hours ?? {});
  if (!hours.success) add("error", "business", "Opening hours", hours.error.issues[0]?.message ?? "Opening hours are not valid.");
  else if (Object.keys(hours.data).length === 0) add("warning", "business", "Opening hours", "No opening hours are set, so the AI cannot answer questions about them.");
  if (!b.address_line1 || !b.city || !b.postcode) add("warning", "business", "Address", "The address is incomplete, so the AI cannot tell patients where you are.");
  if (b.email) { const r = businessFields.shape.email.safeParse(b.email); if (!r.success) add("error", "business", "Email", fieldMessages(r.error)[0]); }

  // Services
  const active = k.services.filter((s) => s.is_active);
  if (active.length === 0) add("warning", "service", "Services", "No services are switched on, so the AI has nothing to quote or book.");
  const seen = new Map<string, string>();
  for (const s of k.services) {
    const r = serviceFields.safeParse({ name: s.name, category: s.category ?? "", description: s.description ?? "", priceCents: s.price_cents, priceIsFrom: s.price_is_from, durationMinutes: s.duration_minutes, additionalInfo: s.additional_info ?? "", keywords: s.keywords ?? "", isActive: s.is_active, sortOrder: s.sort_order });
    if (!r.success) for (const m of fieldMessages(r.error)) add("error", "service", s.name || "Service", m, s.id);
    if (s.is_active && s.price_cents === null) add("warning", "service", s.name, "No price is listed. The AI will tell patients it does not have a price.", s.id);
    const key = s.name.trim().toLowerCase();
    if (s.is_active && key) { if (seen.has(key)) add("warning", "service", s.name, "Another active service has the same name, which can confuse patients and the AI.", s.id); seen.set(key, s.id); }
  }

  // FAQs
  for (const f of k.faqs) {
    const r = faqFields.safeParse({ question: f.question, answer: f.answer, keywords: f.keywords ?? "", isActive: f.is_active, sortOrder: f.sort_order });
    if (!r.success) for (const m of fieldMessages(r.error)) add("error", "faq", f.question || "FAQ", m, f.id);
    else if (f.answer.trim().length < 8) add("warning", "faq", f.question, "This answer is very short. Is it complete?", f.id);
  }

  // Custom information
  for (const e of k.entries) {
    const r = entryFields.safeParse({ kind: e.kind, title: e.title, body: e.body, keywords: e.keywords ?? "", expiresOn: e.expires_on ?? "", isActive: e.is_active, sortOrder: e.sort_order });
    if (!r.success) for (const m of fieldMessages(r.error)) add("error", "entry", e.title || "Custom information", m, e.id);
    else if (e.expires_on && e.expires_on < today) add("warning", "entry", e.title, "This has expired, so the AI will not use it.", e.id);
  }

  const errors = issues.filter((i) => i.level === "error");
  return { errors, warnings: issues.filter((i) => i.level === "warning"), canPublish: errors.length === 0 };
}
