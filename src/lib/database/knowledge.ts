import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isRole, roleHasPermission, type Role } from "@/lib/auth/permissions";
import type { KnowledgeItemDto, KnowledgeOverviewDto, LocationKnowledgeDto, ServiceDto, VersionDto } from "@/lib/knowledge/dto";
import { buildEffective, buildOverview, locationToDto, pendingCounts, type Can, type RawKnowledge, type Row } from "@/lib/knowledge/build";
import { validateKnowledge } from "@/lib/knowledge/validate";
import type { Entity } from "@/lib/knowledge/columns";

/**
 * Reads for the Knowledge Centre, shared by the API routes and the server-rendered screens. Every
 * function takes the signed-in user's client, so Row Level Security decides what comes back; the
 * organisation and practice ids are always applied as explicit filters as well (they come from the
 * session, never from a request).
 */
export interface KnowledgeCtx { practiceId: string; organisationId: string; userId: string; role?: Role }

export const ITEM_COLUMNS =
  "id, organisation_id, practice_id, location_id, category, slot, overrides_item_id, title, body, keywords, data, status, draft, effective_from, expires_on, ai_visible, sort_order, version_no, published_at, published_by, clinically_reviewed_by, clinically_reviewed_on, created_by, updated_by, created_at, updated_at";
export const SERVICE_COLUMNS =
  "id, practice_id, location_id, overrides_service_id, name, category, description, price_cents, price_is_from, duration_minutes, additional_info, keywords, is_active, sort_order, status, draft, effective_from, expires_on, ai_visible, version_no, published_at, created_by, updated_by, created_at, updated_at";
export const LOCATION_COLUMNS = "id, name, is_primary, is_active, address_line1, address_line2, city, postcode, phone, email, website, opening_hours, draft, version_no, published_at";

function must<T>(r: { data: T; error: { message: string } | null }): T {
  if (r.error) throw new Error(r.error.message);
  return r.data;
}

export function canFor(role: Role): Can {
  return {
    edit: roleHasPermission(role, "knowledge.edit"),
    publish: roleHasPermission(role, "knowledge.publish"),
    clinicalReview: roleHasPermission(role, "knowledge.clinical_review"),
    editShared: roleHasPermission(role, "organisation.manage"),
    manageLocations: roleHasPermission(role, "locations.manage"),
  };
}

/** The caller's role in this practice (organisation ownership wins), looked up under their own RLS. */
async function resolveRole(db: SupabaseClient, ctx: KnowledgeCtx): Promise<Role | null> {
  const [org, member] = await Promise.all([
    db.from("organisation_members").select("role").eq("organisation_id", ctx.organisationId).eq("user_id", ctx.userId).maybeSingle(),
    db.from("practice_members").select("role").eq("practice_id", ctx.practiceId).eq("user_id", ctx.userId).eq("status", "active").maybeSingle(),
  ]);
  const role = (must(org) as Row | null)?.role ?? (must(member) as Row | null)?.role;
  return isRole(role) ? role : null;
}

/** Everything the Knowledge Centre needs, as raw rows. */
export async function loadRawKnowledge(db: SupabaseClient, ctx: Pick<KnowledgeCtx, "practiceId" | "organisationId">): Promise<RawKnowledge> {
  const [practice, settings, categories, locations, items, services, publications] = await Promise.all([
    db.from("practices").select("id, organisation_id, name").eq("id", ctx.practiceId).single(),
    db.from("practice_settings").select("draft, knowledge_version, knowledge_published_at").eq("practice_id", ctx.practiceId).maybeSingle(),
    db.from("knowledge_categories").select("key, label, description, ai_handling, sort_order").order("sort_order"),
    db.from("locations").select(LOCATION_COLUMNS).eq("practice_id", ctx.practiceId).order("created_at"),
    // this practice's items (practice and location scope) plus the organisation's shared items
    db.from("knowledge_items").select(ITEM_COLUMNS).eq("organisation_id", ctx.organisationId).or(`practice_id.eq.${ctx.practiceId},practice_id.is.null`),
    db.from("services").select(SERVICE_COLUMNS).eq("practice_id", ctx.practiceId).order("sort_order").order("created_at"),
    db.from("knowledge_publications").select("version_no, published_at, published_by, note, counts").eq("practice_id", ctx.practiceId).order("published_at", { ascending: false }).limit(5),
  ]);
  const raw: RawKnowledge = {
    practice: must(practice) as RawKnowledge["practice"],
    settings: must(settings) as RawKnowledge["settings"],
    categories: (must(categories) as Row[] | null) ?? [],
    locations: (must(locations) as Row[] | null) ?? [],
    items: (must(items) as Row[] | null) ?? [],
    services: (must(services) as Row[] | null) ?? [],
    publications: (must(publications) as Row[] | null) ?? [],
    names: {},
  };
  raw.names = await loadNames(db, [
    ...raw.items.flatMap((i) => [i.created_by, i.updated_by, i.published_by, i.clinically_reviewed_by]),
    ...raw.services.flatMap((s) => [s.created_by, s.updated_by]),
    ...raw.publications.map((p) => p.published_by),
  ]);
  return raw;
}

async function loadNames(db: SupabaseClient, ids: unknown[]): Promise<Record<string, string | null>> {
  const unique = [...new Set(ids.filter((v): v is string => typeof v === "string" && v.length > 0))];
  if (unique.length === 0) return {};
  const users = (must(await db.from("users").select("id, full_name, email").in("id", unique)) as Row[] | null) ?? [];
  return Object.fromEntries(users.map((u) => [u.id as string, ((u.full_name as string | null) || (u.email as string | null)) ?? null]));
}

async function canOf(db: SupabaseClient, ctx: KnowledgeCtx): Promise<Can> {
  const role = ctx.role ?? (await resolveRole(db, ctx));
  return role ? canFor(role) : { edit: false, publish: false, clinicalReview: false, editShared: false, manageLocations: false };
}

export async function loadKnowledgeOverview(db: SupabaseClient, ctx: KnowledgeCtx): Promise<KnowledgeOverviewDto> {
  const [raw, can] = await Promise.all([loadRawKnowledge(db, ctx), canOf(db, ctx)]);
  return buildOverview(raw, { can });
}

export async function getItemDto(db: SupabaseClient, ctx: KnowledgeCtx, id: string): Promise<KnowledgeItemDto | null> {
  return (await loadKnowledgeOverview(db, ctx)).items.find((i) => i.id === id) ?? null;
}

export async function getServiceDto(db: SupabaseClient, ctx: KnowledgeCtx, id: string): Promise<ServiceDto | null> {
  return (await loadKnowledgeOverview(db, ctx)).services.find((s) => s.id === id) ?? null;
}

export async function listLocations(db: SupabaseClient, practiceId: string): Promise<LocationKnowledgeDto[]> {
  const rows = (must(await db.from("locations").select(LOCATION_COLUMNS).eq("practice_id", practiceId).order("created_at")) as Row[] | null) ?? [];
  return rows.map(locationToDto).sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary) || a.name.localeCompare(b.name));
}

export async function getLocationDto(db: SupabaseClient, practiceId: string, id: string): Promise<LocationKnowledgeDto | null> {
  return (await listLocations(db, practiceId)).find((l) => l.id === id) ?? null;
}

/** Version history of one entity, newest first. RLS limits it to entities the caller may see. */
export async function listVersions(db: SupabaseClient, entityType: Entity, entityId: string): Promise<VersionDto[]> {
  const rows = (must(await db.from("knowledge_versions").select("version_no, created_at, created_by, change_note, snapshot")
    .eq("entity_type", entityType).eq("entity_id", entityId).order("version_no", { ascending: false })) as Row[] | null) ?? [];
  const names = await loadNames(db, rows.map((r) => r.created_by));
  return rows.map((r) => ({
    versionNo: Number(r.version_no), createdAt: r.created_at as string, createdByName: r.created_by ? names[r.created_by as string] ?? null : null,
    changeNote: (r.change_note as string | null) ?? null, snapshot: (r.snapshot ?? {}) as Record<string, unknown>,
  }));
}

/** What a publish for a scope would do: its validation and how many things are pending. */
export async function loadPublishCheck(db: SupabaseClient, ctx: KnowledgeCtx, scope: "practice" | "organisation") {
  const raw = await loadRawKnowledge(db, ctx);
  const counts = pendingCounts(raw);
  const check = validateKnowledge(buildEffective(raw, scope));
  return { check, pending: scope === "practice" ? counts.practice : counts.shared };
}
