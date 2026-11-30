import { requirePracticeContext } from "@/lib/api/auth";
import { handle } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { getServiceDto } from "@/lib/database/knowledge";
import { serviceCreateSchema } from "@/lib/validation/knowledge";
import { invalid } from "@/app/api/patients/_shared";
import { knowledgeCtx, rethrowKnowledge } from "../knowledge/_shared";

export const dynamic = "force-dynamic";

/**
 * POST /api/services — add a service or treatment with its price. Starts as an unpublished DRAFT.
 * `locationId` makes it a price for one location; `overridesServiceId` replaces a practice-wide
 * service at that location. (Listing is part of GET /api/knowledge.)
 */
export function POST(req: Request) {
  return handle(async () => {
    const ctx = await requirePracticeContext({ permission: "knowledge.edit" });
    const input = serviceCreateSchema.parse(await readJson(req));
    if (input.locationId) {
      const { data, error } = await ctx.supabase.from("locations").select("id").eq("practice_id", ctx.practiceId).eq("id", input.locationId).maybeSingle();
      if (error) throw error;
      if (!data) throw invalid("That location is not part of this practice.");
    }
    const { data, error } = await ctx.supabase.from("services").insert({
      practice_id: ctx.practiceId,
      name: input.name,
      category: input.category ?? null,
      description: input.description ?? null,
      price_cents: input.priceCents ?? null,
      price_is_from: input.priceIsFrom ?? false,
      duration_minutes: input.durationMinutes ?? null,
      additional_info: input.additionalInfo ?? null,
      keywords: input.keywords ?? null,
      is_active: input.isActive ?? true,
      sort_order: input.sortOrder ?? 0,
      location_id: input.locationId ?? null,
      overrides_service_id: input.overridesServiceId ?? null,
      effective_from: input.effectiveFrom ?? null,
      expires_on: input.expiresOn ?? null,
      ai_visible: input.aiVisible ?? true,
    }).select("id").single();
    if (error) rethrowKnowledge(error);
    return ok(await getServiceDto(ctx.supabase, knowledgeCtx(ctx), (data as { id: string }).id), 201);
  });
}
