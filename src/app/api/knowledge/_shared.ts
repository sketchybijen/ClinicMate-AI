import type { SupabaseClient } from "@supabase/supabase-js";
import { ApiError, forbidden, notFound } from "@/lib/api/errors";
import { can, type Permission } from "@/lib/auth/permissions";
import type { AuthContext } from "@/lib/api/auth";
import { ok } from "@/lib/api/response";
import { listVersions, type KnowledgeCtx } from "@/lib/database/knowledge";
import type { Entity } from "@/lib/knowledge/columns";
import { restoreSchema } from "@/lib/validation/knowledge";
import { conflictError, invalid, rethrow, type DbError } from "@/app/api/patients/_shared";

/**
 * Helpers shared by the Knowledge Centre routes (items, services, locations). A file that is not
 * named route.ts is never routable, so this is safe inside the app directory.
 *
 * The rules every write follows:
 *   - the organisation and practice come from the session, never from the request;
 *   - writes use the signed-in user's client, so Row Level Security applies;
 *   - content changes go to the row's `draft` (nothing reaches patients until publish);
 *     only ai_visible (a safety switch), archiving and name/active flags are immediate.
 */

export type Row = Record<string, unknown>;

export const knowledgeCtx = (ctx: AuthContext): KnowledgeCtx => ({ practiceId: ctx.practiceId, organisationId: ctx.organisationId, userId: ctx.user.id, role: ctx.role });

/** An empty request body is treated as {}. Anything else must be valid JSON. */
export async function readOptionalJson(req: Request): Promise<unknown> {
  const text = await req.text();
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(400, "invalid_json", "Request body must be valid JSON");
  }
}

/** Map a Postgres error to a friendly API error. Anything unexpected is rethrown (generic 500, logged). */
export function rethrowKnowledge(error: DbError): never {
  const m = error.message ?? "";
  if (error.code === "42501" && /status can only change/.test(m)) throw conflictError("That change is not allowed from the content's current status.");
  rethrow(error, {
    "23514": invalid(
      /_dates/.test(m) ? "The expiry date must be on or after the effective date."
        : /^an item can only|^an item/.test(m) ? m
        : "That change is not allowed. Check the values and try again."),
    "23505": conflictError(
      /locations_name_per_practice/.test(m) ? "A location with that name already exists."
        : /knowledge_items_slot_per_scope/.test(m) ? "There is already an item for that setting here. Edit it, or archive it first."
        : "That already exists."),
    "23503": invalid("That category, location or item does not exist."),
    "42501": forbidden("You do not have permission to do that."),
  });
}

export type Kind = "item" | "service" | "location";
const TABLES: Record<Kind, { table: "knowledge_items" | "services" | "locations"; scope: "organisation_id" | "practice_id"; label: string }> = {
  item: { table: "knowledge_items", scope: "organisation_id", label: "Knowledge item" },
  service: { table: "services", scope: "practice_id", label: "Service" },
  location: { table: "locations", scope: "practice_id", label: "Location" },
};

/** Which permission may change this row. Organisation-shared items need organisation.manage. */
export function writePermission(kind: Kind, row: Row): Permission {
  if (kind === "location") return "locations.manage";
  if (kind === "item" && row.practice_id == null) return "organisation.manage";
  return "knowledge.edit";
}

/**
 * Load one row for a write: 404 if it is not in the caller's organisation/practice (the explicit
 * filter plus RLS), 403 if the caller's role may not change it.
 */
export async function loadForWrite(db: SupabaseClient, ctx: AuthContext, kind: Kind, id: string, columns: string): Promise<Row> {
  const t = TABLES[kind];
  const scopeValue = t.scope === "organisation_id" ? ctx.organisationId : ctx.practiceId;
  const { data, error } = await db.from(t.table).select(columns).eq("id", id).eq(t.scope, scopeValue).maybeSingle();
  if (error) throw error;
  const row = data as unknown as Row | null;
  // An item of another practice in the same organisation is invisible here, whatever RLS allows an owner to see.
  if (!row || (kind === "item" && row.practice_id != null && row.practice_id !== ctx.practiceId)) throw notFound(`${t.label} not found`);
  if (!can(ctx, writePermission(kind, row))) throw forbidden("Your role cannot change this.");
  return row;
}

/** Archive (immediate) or restore an archived row as a draft. */
export async function changeStatus(db: SupabaseClient, ctx: AuthContext, kind: "item" | "service", id: string, to: "archived" | "draft"): Promise<void> {
  const row = await loadForWrite(db, ctx, kind, id, "id, practice_id, status");
  if (to === "archived" && row.status === "archived") throw conflictError("This is already archived.");
  if (to === "draft" && row.status !== "archived") throw conflictError("Only archived content can be restored.");
  const t = TABLES[kind];
  const { error } = await db.from(t.table).update({ status: to }).eq("id", id);
  if (error) rethrowKnowledge(error);
}

/** Only never-published drafts can be deleted; everything else is archived. */
export async function deleteDraft(db: SupabaseClient, ctx: AuthContext, kind: "item" | "service", id: string): Promise<void> {
  const row = await loadForWrite(db, ctx, kind, id, "id, practice_id, status, published_at");
  const message = "Published content is archived, not deleted.";
  if (row.status !== "draft" || row.published_at != null) throw conflictError(message);
  const t = TABLES[kind];
  const { data, error } = await db.from(t.table).delete().eq("id", id).select("id");
  if (error) rethrowKnowledge(error);
  if (!(data as unknown[] | null)?.length) throw conflictError(message);
}

/** Version history, newest first. 404 if the row is not visible to the caller. */
export async function historyResponse(db: SupabaseClient, ctx: AuthContext, kind: Kind, id: string) {
  const t = TABLES[kind];
  const scopeValue = t.scope === "organisation_id" ? ctx.organisationId : ctx.practiceId;
  const { data, error } = await db.from(t.table).select("id").eq("id", id).eq(t.scope, scopeValue).maybeSingle();
  if (error) throw error;
  if (!data) throw notFound(`${t.label} not found`);
  return ok(await listVersions(db, kind as Entity, id));
}

/** Copy an old version into the DRAFT (never live). */
export async function restoreVersion(db: SupabaseClient, ctx: AuthContext, kind: Kind, id: string, body: unknown) {
  const { versionNo } = restoreSchema.parse(body);
  await loadForWrite(db, ctx, kind, id, kind === "item" ? "id, practice_id" : "id");
  const { data, error } = await db.rpc("restore_knowledge_version", { p_entity_type: kind, p_entity_id: id, p_version_no: versionNo });
  if (error) {
    if (error.code === "P0002") throw notFound("That version cannot be restored (it does not exist, or the content is archived).");
    rethrowKnowledge(error);
  }
  return ok({ restored: true, versionNo, ...(data as object) });
}

/** Postgres date-only validation helper for merged draft values. */
export function datesInOrder(from: unknown, to: unknown): boolean {
  return !from || !to || String(from) <= String(to);
}

/** A postcode that is well-formed must also exist (postcodes.io; fails open if the service is down). */
export async function assertPostcodeExists(postcode: string | null | undefined): Promise<void> {
  if (!postcode) return;
  const { checkPostcodeExists } = await import("@/lib/address/postcode");
  if ((await checkPostcodeExists(postcode)) === "not_found") {
    throw new ApiError(422, "validation_error", "Invalid input", [{ path: "postcode", message: "We couldn't find that postcode. Please check it and try again." }]);
  }
}
