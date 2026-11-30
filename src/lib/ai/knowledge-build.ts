/**
 * Turns Knowledge Centre v2 rows into the `Knowledge` the assistant is given. Pure functions, shared by
 * the production loader (src/lib/database/ai.ts) and the integration-test loader, so both assemble
 * knowledge identically.
 *
 * Two inputs feed it:
 *   published mode  rows returned by the database functions ai_knowledge_items() / ai_services()
 *                   (the database already decided what is usable)
 *   preview mode    raw rows with unpublished drafts overlaid, filtered here by the TypeScript twin of
 *                   those functions (src/lib/knowledge/resolve.ts)
 */
import { assistantUse, resolveForAssistant, REASON_LABELS, type ResolvableItem } from "@/lib/knowledge/resolve";
import type { AiHandling } from "@/lib/knowledge/dto";
import type { OpeningHours } from "@/lib/validation/practice";
import { formatAddress } from "./knowledge";
import type { Knowledge, KnowledgeEntry, ServiceInfo } from "./types";

export const MAX_FAQS = 6;
export const MAX_ENTRIES = 10;

/** Single-value "slot" items that feed the fixed policy fields of Knowledge.settings. */
export const SLOT_FIELDS = {
  cancellation_policy: "cancellationPolicy",
  deposit_policy: "depositPolicy",
  late_arrival_policy: "lateArrivalPolicy",
  refund_policy: "refundPolicy",
  payment_methods: "paymentMethods",
  appointment_preparation: "appointmentPreparation",
  booking_instructions: "bookingInstructions",
  greeting_message: "greetingMessage",
  parking_directions: "parkingDirections",
} as const satisfies Record<string, keyof Knowledge["settings"]>;

export interface CategoryInfo { label: string; aiHandling: AiHandling }
export type CategoryMap = Record<string, CategoryInfo>;

export interface KnowledgeRow extends ResolvableItem {
  categoryLabel: string;
  title: string;
  body: string;
  keywords: string | null;
  data: Record<string, unknown>;
  sortOrder: number;
}

export interface ServiceRow extends ResolvableItem {
  name: string; description: string | null; priceCents: number | null; priceIsFrom: boolean;
  durationMinutes: number | null; additionalInfo: string | null; keywords: string | null; sortOrder: number;
  /** The free-text service category shown to patients (e.g. "Hygiene"). */
  serviceCategory: string | null;
}

type Db = Record<string, unknown>;
const str = (v: unknown) => (v == null ? null : v instanceof Date ? v.toISOString().slice(0, 10) : String(v));

const CLINICAL_KEYS = ["title", "body", "data"];

/**
 * A knowledge_items row as the assistant sees it. `applyDraft` (preview) overlays pending edits and treats an
 * unpublished draft as live; changing quote-only wording in a draft drops its clinical review, exactly as
 * publishing would.
 */
export function itemFromDb(r: Db, categories: CategoryMap, opts: { applyDraft?: boolean } = {}): KnowledgeRow {
  const draft = opts.applyDraft ? (r.draft as Db | null) : null;
  const v = (k: string) => (draft && k in draft ? draft[k] : r[k]);
  const cat = categories[r.category as string] ?? { label: String(r.category), aiHandling: "answer" as const };
  const clinicalChange = Boolean(draft && CLINICAL_KEYS.some((k) => k in draft));
  const status = r.status as KnowledgeRow["status"];
  return {
    id: r.id as string,
    practiceId: str(r.practice_id), locationId: str(r.location_id),
    category: r.category as string, categoryLabel: cat.label, aiHandling: cat.aiHandling,
    slot: str(r.slot), overridesItemId: str(r.overrides_item_id),
    title: v("title") as string, body: v("body") as string, keywords: str(v("keywords")),
    data: ((v("data") ?? {}) as Record<string, unknown>),
    sortOrder: Number(v("sort_order") ?? 0),
    status: opts.applyDraft && status === "draft" ? "published" : status,
    aiVisible: Boolean(v("ai_visible")),
    effectiveFrom: str(v("effective_from")), expiresOn: str(v("expires_on")),
    clinicallyReviewedOn: clinicalChange ? null : str(r.clinically_reviewed_on),
  };
}

export function serviceFromDb(r: Db, opts: { applyDraft?: boolean } = {}): ServiceRow {
  const draft = opts.applyDraft ? (r.draft as Db | null) : null;
  const v = (k: string) => (draft && k in draft ? draft[k] : r[k]);
  const status = r.status as ServiceRow["status"];
  return {
    id: r.id as string, practiceId: str(r.practice_id), locationId: str(r.location_id),
    category: "services", aiHandling: "answer", slot: null, overridesItemId: str(r.overrides_service_id),
    status: opts.applyDraft && status === "draft" ? "published" : status,
    aiVisible: Boolean(v("ai_visible")), effectiveFrom: str(v("effective_from")), expiresOn: str(v("expires_on")),
    clinicallyReviewedOn: null, isActive: Boolean(v("is_active")),
    name: v("name") as string, description: str(v("description")),
    priceCents: v("price_cents") == null ? null : Number(v("price_cents")), priceIsFrom: Boolean(v("price_is_from")),
    durationMinutes: v("duration_minutes") == null ? null : Number(v("duration_minutes")),
    additionalInfo: str(v("additional_info")), keywords: str(v("keywords")),
    sortOrder: Number(v("sort_order") ?? 0), serviceCategory: str(v("category")),
  };
}

/** Preview: filter raw rows (drafts already overlaid) to what the assistant would use, and say what it would not. */
export function resolvePreview(items: KnowledgeRow[], services: ServiceRow[], ctx: { today: string; locationId: string | null }) {
  const usableItems = resolveForAssistant(items, ctx);
  const usableServices = resolveForAssistant(services, ctx);
  const notUsed: NonNullable<Knowledge["notUsed"]> = [];
  for (const i of items) {
    const u = assistantUse(i, { ...ctx, all: items });
    if (!u.using && u.reason !== "archived" && u.reason !== "other_location") notUsed.push({ title: i.title, category: i.categoryLabel, reason: REASON_LABELS[u.reason] });
  }
  for (const s of services) {
    const u = assistantUse(s, { ...ctx, all: services });
    if (!u.using && u.reason !== "archived" && u.reason !== "other_location") notUsed.push({ title: s.name, category: "Services and prices", reason: REASON_LABELS[u.reason] });
  }
  return { items: usableItems, services: usableServices, notUsed };
}

export interface BuildInput {
  practice: { name: string; timezone: string; currency: string };
  location: {
    addressLine1: string | null; addressLine2: string | null; city: string | null; postcode: string | null;
    phone: string | null; email: string | null; website: string | null; openingHours: unknown;
  };
  /** Items the assistant may use (already resolved). */
  items: KnowledgeRow[];
  services: ServiceRow[];
  /** Item ids in relevance order for this question (full-text search or in-memory ranking). */
  rankedItemIds: string[];
  notUsed?: Knowledge["notUsed"];
}

const entryKind = (i: KnowledgeRow) => (i.category === "promotions" ? "promotion" : i.data.legacy_kind === "instruction" ? "instruction" : "info");

export function buildKnowledge(input: BuildInput): Knowledge {
  const settings: Knowledge["settings"] = {
    greetingMessage: null, cancellationPolicy: null, depositPolicy: null, bookingInstructions: null,
    lateArrivalPolicy: null, refundPolicy: null, paymentMethods: null, appointmentPreparation: null, parkingDirections: null,
  };
  const rest: KnowledgeRow[] = [];
  for (const i of input.items) {
    const field = i.slot ? (SLOT_FIELDS as Record<string, keyof Knowledge["settings"]>)[i.slot] : undefined;
    if (field) settings[field] = i.body; else rest.push(i);
  }
  const ranked = new Map(input.rankedItemIds.map((id, n) => [id, n]));
  const byOrder = (a: KnowledgeRow, b: KnowledgeRow) => a.sortOrder - b.sortOrder || a.title.localeCompare(b.title);

  // FAQs: best matches first, topped up with the first FAQs so a loosely worded question still has context.
  const faqs = rest.filter((i) => i.category === "faqs").sort(byOrder);
  const faqOrder = [...faqs.filter((f) => ranked.has(f.id)).sort((a, b) => ranked.get(a.id)! - ranked.get(b.id)!), ...faqs];
  const faqPicked = [...new Set(faqOrder)].slice(0, MAX_FAQS);

  // Promotions and special instructions apply broadly: always included. Everything else only when relevant.
  const others = rest.filter((i) => i.category !== "faqs").sort(byOrder);
  const entryPicked = others.filter((i) => entryKind(i) !== "info" || ranked.has(i.id)).slice(0, MAX_ENTRIES);

  const entries: KnowledgeEntry[] = entryPicked.map((i) => ({
    title: i.title, body: i.body, kind: entryKind(i), keywords: i.keywords,
    category: i.category, categoryLabel: i.categoryLabel, verbatimOnly: i.aiHandling === "quote_only",
  }));
  const services: ServiceInfo[] = [...input.services].sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)).map((s) => ({
    id: s.id, name: s.name, category: s.serviceCategory, description: s.description, priceCents: s.priceCents, priceIsFrom: s.priceIsFrom,
    durationMinutes: s.durationMinutes, additionalInfo: s.additionalInfo, keywords: s.keywords,
  }));

  const l = input.location;
  return {
    practice: {
      name: input.practice.name,
      address: formatAddress({ addressLine1: l.addressLine1, addressLine2: l.addressLine2, city: l.city, postcode: l.postcode }),
      phone: l.phone, email: l.email, website: l.website, timezone: input.practice.timezone, currency: input.practice.currency,
      openingHours: (l.openingHours ?? {}) as OpeningHours,
    },
    settings,
    services,
    faqs: faqPicked.map((f) => ({ question: f.title, answer: f.body, keywords: f.keywords })),
    entries,
    ...(input.notUsed ? { notUsed: input.notUsed } : {}),
  };
}

