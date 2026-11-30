import { requirePracticeContext } from "@/lib/api/auth";
import { forbidden } from "@/lib/api/errors";
import { handle } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { can } from "@/lib/auth/permissions";
import { getItemDto } from "@/lib/database/knowledge";
import { itemCreateSchema } from "@/lib/validation/knowledge";
import { invalid } from "@/app/api/patients/_shared";
import { knowledgeCtx, rethrowKnowledge } from "../_shared";

export const dynamic = "force-dynamic";

/**
 * POST /api/knowledge/items — add knowledge. It starts as an unpublished DRAFT (a database trigger
 * forces this). Scope: "practice" (this practice), "location" (one site of this practice) or
 * "organisation" (shared with every practice in the group: organisation owners only).
 * The organisation and practice come from the session; the body cannot choose them.
 */
export function POST(req: Request) {
  return handle(async () => {
    const ctx = await requirePracticeContext();
    if (!can(ctx, "knowledge.edit") && !can(ctx, "organisation.manage")) throw forbidden("Your role cannot add knowledge.");
    const input = itemCreateSchema.parse(await readJson(req));
    if (input.scope === "organisation" ? !can(ctx, "organisation.manage") : !can(ctx, "knowledge.edit")) {
      throw forbidden(input.scope === "organisation" ? "Only an organisation owner can add shared knowledge." : "Your role cannot add knowledge.");
    }

    if (input.scope === "location") {
      const { data, error } = await ctx.supabase.from("locations").select("id").eq("practice_id", ctx.practiceId).eq("id", input.locationId!).maybeSingle();
      if (error) throw error;
      if (!data) throw invalid("That location is not part of this practice.");
    }

    const { data, error } = await ctx.supabase.from("knowledge_items").insert({
      organisation_id: ctx.organisationId,
      practice_id: input.scope === "organisation" ? null : ctx.practiceId,
      location_id: input.scope === "location" ? input.locationId : null,
      category: input.category,
      slot: input.slot ?? null,
      overrides_item_id: input.overridesItemId ?? null,
      title: input.title,
      body: input.body,
      keywords: input.keywords ?? null,
      data: input.data ?? {},
      effective_from: input.effectiveFrom ?? null,
      expires_on: input.expiresOn ?? null,
      ai_visible: input.aiVisible ?? true,
      sort_order: input.sortOrder ?? 0,
    }).select("id").single();
    if (error) rethrowKnowledge(error);
    return ok(await getItemDto(ctx.supabase, knowledgeCtx(ctx), (data as { id: string }).id), 201);
  });
}
