import type {
  AiHandling, CategoryDto, KnowledgeItemDto, KnowledgeOverviewDto, KnowledgeScope, LocationKnowledgeDto, ServiceDto,
} from "./dto";
import { camelKeys, isPending } from "./columns";
import { assistantUse, type ResolvableItem } from "./resolve";
import { validateKnowledge, type EffectiveKnowledge } from "./validate";

/**
 * Pure builders: raw database rows (snake_case, as read under the caller's RLS) -> the DTOs the API
 * returns and the validator checks. No I/O, so every rule here is unit-tested without a database.
 * "Pending" always means: the live values with the row's draft laid over them, i.e. what would go
 * live if published now.
 */
export type Row = Record<string, unknown>;

export interface RawKnowledge {
  practice: { id: string; organisation_id: string; name: string };
  settings: { draft: { name?: string } | null; knowledge_version: number; knowledge_published_at: string | null } | null;
  categories: Row[];
  locations: Row[];
  /** Practice, location and organisation-shared items that apply to this practice (archived included). */
  items: Row[];
  services: Row[];
  /** Latest publication rows for this practice, newest first. */
  publications: Row[];
  /** user id -> display name (full name, else email) */
  names: Record<string, string | null>;
}

export interface Can { edit: boolean; publish: boolean; clinicalReview: boolean; editShared: boolean; manageLocations: boolean }

const str = (v: unknown) => (v == null ? null : String(v));
const num = (v: unknown) => (v == null ? null : Number(v));
const today = () => new Date().toISOString().slice(0, 10);

export function categoriesToDto(rows: Row[]): CategoryDto[] {
  return rows
    .map((c) => ({ key: c.key as string, label: c.label as string, description: c.description as string, aiHandling: c.ai_handling as AiHandling, sortOrder: Number(c.sort_order ?? 0) }))
    .sort((a, b) => a.sortOrder - b.sortOrder);
}

const overlay = (row: Row): Row => ({ ...row, ...((row.draft as Row | null) ?? {}) });
const scopeOf = (row: Row): KnowledgeScope => (row.location_id ? "location" : row.practice_id ? "practice" : "organisation");
const nameOf = (raw: RawKnowledge, id: unknown) => (id ? raw.names[String(id)] ?? null : null);
const WORDING_KEYS = ["title", "body", "data"];

interface ItemCtx { raw: RawKnowledge; categories: Map<string, CategoryDto>; resolvables: ResolvableItem[]; primaryLocationId: string | null; can: Can; today: string }

function toResolvable(row: Row, categories: Map<string, CategoryDto>): ResolvableItem {
  return {
    id: row.id as string, practiceId: str(row.practice_id), locationId: str(row.location_id), category: row.category as string,
    aiHandling: categories.get(row.category as string)?.aiHandling ?? "answer", slot: str(row.slot), overridesItemId: str(row.overrides_item_id),
    status: row.status as ResolvableItem["status"], aiVisible: Boolean(row.ai_visible), effectiveFrom: str(row.effective_from),
    expiresOn: str(row.expires_on), clinicallyReviewedOn: str(row.clinically_reviewed_on),
  };
}

export function itemToDto(row: Row, c: ItemCtx): KnowledgeItemDto {
  const category = c.categories.get(row.category as string);
  const aiHandling = category?.aiHandling ?? "answer";
  const pendingNow = isPending({ status: row.status as string, draft: row.draft });
  const eff = overlay(row);
  const scope = scopeOf(row);
  const loc = c.raw.locations.find((l) => l.id === row.location_id);
  const overrides = row.overrides_item_id ? c.raw.items.find((i) => i.id === row.overrides_item_id) : null;
  const resolvable = c.resolvables.find((r) => r.id === row.id) ?? toResolvable(row, c.categories);
  return {
    id: row.id as string, scope, practiceId: str(row.practice_id), locationId: str(row.location_id), locationName: loc ? (loc.name as string) : null,
    inherited: scope === "organisation" && !c.can.editShared,
    category: row.category as string, categoryLabel: category?.label ?? (row.category as string), aiHandling,
    slot: str(row.slot), overridesItemId: str(row.overrides_item_id), overridesTitle: overrides ? (overrides.title as string) : null,
    title: row.title as string, body: row.body as string, keywords: str(row.keywords), data: (row.data ?? {}) as Record<string, unknown>,
    effectiveFrom: str(row.effective_from), expiresOn: str(row.expires_on), aiVisible: Boolean(row.ai_visible), sortOrder: Number(row.sort_order ?? 0),
    pending: pendingNow
      ? { title: eff.title as string, body: eff.body as string, keywords: str(eff.keywords), data: (eff.data ?? {}) as Record<string, unknown>, effectiveFrom: str(eff.effective_from), expiresOn: str(eff.expires_on), sortOrder: Number(eff.sort_order ?? 0) }
      : null,
    status: row.status as KnowledgeItemDto["status"], hasPendingChanges: pendingNow, versionNo: Number(row.version_no ?? 0),
    publishedAt: str(row.published_at), publishedByName: nameOf(c.raw, row.published_by),
    clinicallyReviewedOn: str(row.clinically_reviewed_on), clinicallyReviewedByName: nameOf(c.raw, row.clinically_reviewed_by),
    needsClinicalReview: aiHandling === "quote_only" && row.status === "published" && !row.clinically_reviewed_on,
    createdByName: nameOf(c.raw, row.created_by), updatedByName: nameOf(c.raw, row.updated_by), updatedAt: row.updated_at as string,
    assistant: assistantUse(resolvable, { today: c.today, locationId: c.primaryLocationId, all: c.resolvables }),
  };
}

const SERVICE_PENDING_KEYS = ["name", "category", "description", "priceCents", "priceIsFrom", "durationMinutes", "additionalInfo", "keywords", "isActive", "sortOrder", "effectiveFrom", "expiresOn"];

export function serviceToDto(row: Row, raw: RawKnowledge, all: ResolvableItem[], primaryLocationId: string | null, now: string): ServiceDto {
  const pendingNow = isPending({ status: row.status as string, draft: row.draft });
  const loc = raw.locations.find((l) => l.id === row.location_id);
  const draft = camelKeys(row.draft as Row | null);
  const pending = pendingNow ? (Object.fromEntries(Object.entries(draft).filter(([k]) => SERVICE_PENDING_KEYS.includes(k))) as ServiceDto["pending"]) : null;
  const self = all.find((r) => r.id === row.id)!;
  return {
    id: row.id as string, locationId: str(row.location_id), locationName: loc ? (loc.name as string) : null, overridesServiceId: str(row.overrides_service_id),
    name: row.name as string, category: str(row.category), description: str(row.description), priceCents: num(row.price_cents), priceIsFrom: Boolean(row.price_is_from),
    durationMinutes: num(row.duration_minutes), additionalInfo: str(row.additional_info), keywords: str(row.keywords),
    effectiveFrom: str(row.effective_from), expiresOn: str(row.expires_on), aiVisible: Boolean(row.ai_visible), isActive: Boolean(row.is_active), sortOrder: Number(row.sort_order ?? 0),
    pending, status: row.status as ServiceDto["status"], hasPendingChanges: pendingNow, versionNo: Number(row.version_no ?? 0), publishedAt: str(row.published_at),
    createdByName: nameOf(raw, row.created_by), updatedByName: nameOf(raw, row.updated_by), updatedAt: row.updated_at as string,
    assistant: assistantUse(self, { today: now, locationId: primaryLocationId, all }),
  };
}

const LOCATION_PENDING_KEYS = ["addressLine1", "addressLine2", "city", "postcode", "phone", "email", "website", "openingHours"];

export function locationToDto(row: Row): LocationKnowledgeDto {
  const draft = row.draft as Row | null;
  const pending = draft ? (Object.fromEntries(Object.entries(camelKeys(draft)).filter(([k]) => LOCATION_PENDING_KEYS.includes(k))) as LocationKnowledgeDto["pending"]) : null;
  return {
    id: row.id as string, name: row.name as string, isPrimary: Boolean(row.is_primary), isActive: Boolean(row.is_active),
    addressLine1: str(row.address_line1), addressLine2: str(row.address_line2), city: str(row.city), postcode: str(row.postcode),
    phone: str(row.phone), email: str(row.email), website: str(row.website), openingHours: (row.opening_hours ?? {}) as Record<string, unknown>,
    pending, hasPendingChanges: draft != null, versionNo: Number(row.version_no ?? 0), publishedAt: str(row.published_at),
  };
}

function serviceResolvable(row: Row): ResolvableItem {
  return {
    id: row.id as string, practiceId: str(row.practice_id), locationId: str(row.location_id), category: "services", aiHandling: "answer", slot: null,
    overridesItemId: str(row.overrides_service_id), status: row.status as ResolvableItem["status"], aiVisible: Boolean(row.ai_visible),
    effectiveFrom: str(row.effective_from), expiresOn: str(row.expires_on), clinicallyReviewedOn: null, isActive: Boolean(row.is_active),
  };
}

/** The values that would go live for a scope, shaped for validateKnowledge. */
export function buildEffective(raw: RawKnowledge, scope: "practice" | "organisation"): EffectiveKnowledge {
  const categories = new Map(categoriesToDto(raw.categories).map((c) => [c.key, c]));
  const items = raw.items
    .filter((i) => i.status !== "archived" && (scope === "organisation" ? i.practice_id == null : i.practice_id != null))
    .map((row) => {
      const eff = overlay(row);
      const draft = (row.draft as Row | null) ?? {};
      return {
        id: row.id as string, title: eff.title as string, body: eff.body as string, keywords: str(eff.keywords), category: row.category as string,
        aiHandling: categories.get(row.category as string)?.aiHandling ?? ("answer" as const),
        effectiveFrom: str(eff.effective_from), expiresOn: str(eff.expires_on), status: row.status === "published" ? ("published" as const) : ("draft" as const),
        practiceId: str(row.practice_id), clinicallyReviewedOn: str(row.clinically_reviewed_on),
        wordingChanged: WORDING_KEYS.some((k) => k in draft),
      };
    });
  return {
    scope,
    practiceName: raw.settings?.draft?.name ?? raw.practice.name,
    categories: [...categories.keys()],
    items,
    locations: raw.locations.map((row) => {
      const eff = overlay(row);
      return {
        id: row.id as string, name: row.name as string, isPrimary: Boolean(row.is_primary), isActive: Boolean(row.is_active),
        addressLine1: str(eff.address_line1), city: str(eff.city), postcode: str(eff.postcode), phone: str(eff.phone), email: str(eff.email), openingHours: eff.opening_hours,
      };
    }),
    services: raw.services.filter((s) => s.status !== "archived").map((row) => {
      const eff = overlay(row);
      return {
        id: row.id as string, name: eff.name as string, category: str(eff.category), description: str(eff.description), priceCents: num(eff.price_cents),
        priceIsFrom: Boolean(eff.price_is_from), durationMinutes: num(eff.duration_minutes), additionalInfo: str(eff.additional_info), keywords: str(eff.keywords),
        isActive: Boolean(eff.is_active), sortOrder: Number(eff.sort_order ?? 0), effectiveFrom: str(eff.effective_from), expiresOn: str(eff.expires_on),
      };
    }),
  };
}

/** How many things a publish would promote, per scope. */
export function pendingCounts(raw: RawKnowledge): { practice: number; shared: number } {
  const pending = (r: Row) => isPending({ status: r.status as string, draft: r.draft });
  const practice =
    raw.items.filter((i) => i.practice_id != null && pending(i)).length +
    raw.services.filter(pending).length +
    raw.locations.filter((l) => l.draft != null).length +
    (raw.settings?.draft?.name ? 1 : 0);
  const shared = raw.items.filter((i) => i.practice_id == null && pending(i)).length;
  return { practice, shared };
}

export function buildOverview(raw: RawKnowledge, opts: { can: Can; today?: string }): KnowledgeOverviewDto {
  const now = opts.today ?? today();
  const categoriesDto = categoriesToDto(raw.categories);
  const categories = new Map(categoriesDto.map((c) => [c.key, c]));
  const locations = raw.locations.map(locationToDto).sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || a.name.localeCompare(b.name));
  const primaryLocationId = locations.find((l) => l.isPrimary)?.id ?? null;
  const resolvables = raw.items.map((r) => toResolvable(r, categories));
  const serviceResolvables = raw.services.map(serviceResolvable);
  const ctx: ItemCtx = { raw, categories, resolvables, primaryLocationId, can: opts.can, today: now };

  const items = raw.items
    .map((r) => itemToDto(r, ctx))
    .sort((a, b) => (categories.get(a.category)?.sortOrder ?? 0) - (categories.get(b.category)?.sortOrder ?? 0) || a.sortOrder - b.sortOrder || a.title.localeCompare(b.title));
  const services = raw.services
    .map((r) => serviceToDto(r, raw, serviceResolvables, primaryLocationId, now))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));

  const check = validateKnowledge(buildEffective(raw, "practice"), now);
  const counts = pendingCounts(raw);
  return {
    practice: { id: raw.practice.id, organisationId: raw.practice.organisation_id, name: raw.practice.name, pendingName: raw.settings?.draft?.name ?? null },
    categories: categoriesDto,
    locations, items, services,
    publish: {
      version: raw.settings?.knowledge_version ?? 0, publishedAt: raw.settings?.knowledge_published_at ?? null,
      pendingPractice: counts.practice, pendingShared: counts.shared,
      recent: raw.publications.slice(0, 5).map((p) => ({
        versionNo: Number(p.version_no), publishedAt: p.published_at as string, byName: nameOf(raw, p.published_by), note: str(p.note),
        counts: (p.counts ?? {}) as Record<string, number>,
      })),
    },
    validation: {
      errors: check.errors.map((i) => ({ id: i.id ?? null, section: i.section, label: i.label, message: i.message })),
      warnings: check.warnings.map((i) => ({ id: i.id ?? null, section: i.section, label: i.label, message: i.message })),
      canPublish: check.canPublish,
    },
    can: opts.can,
  };
}
