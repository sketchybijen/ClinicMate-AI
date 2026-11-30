import { requirePracticeContext } from "@/lib/api/auth";
import { ApiError, conflict, forbidden } from "@/lib/api/errors";
import { handle } from "@/lib/api/route";
import { ok } from "@/lib/api/response";
import { can } from "@/lib/auth/permissions";
import { loadPublishCheck } from "@/lib/database/knowledge";
import { publishSchema } from "@/lib/validation/knowledge";
import { knowledgeCtx, readOptionalJson } from "../_shared";

export const dynamic = "force-dynamic";

/**
 * POST /api/knowledge/publish { note?, scope?: "practice" | "organisation" } — make every pending
 * change available to the assistant. "practice" publishes this practice's items, services, location
 * details and name (needs knowledge.publish); "organisation" publishes the shared items (organisation
 * owners). Validates first (errors block, warnings are returned); then ONE database transaction
 * promotes everything, writes a version snapshot per changed record, and any database rule violation
 * aborts the whole publish with nothing changed.
 */
export function POST(req: Request) {
  return handle(async () => {
    const ctx = await requirePracticeContext();
    const { note, scope } = publishSchema.parse(await readOptionalJson(req));
    if (scope === "organisation" ? !can(ctx, "organisation.manage") : !can(ctx, "knowledge.publish")) {
      throw forbidden(scope === "organisation" ? "Only an organisation owner can publish shared knowledge." : "Your role cannot publish.");
    }

    const { check, pending } = await loadPublishCheck(ctx.supabase, knowledgeCtx(ctx), scope);
    if (pending === 0) throw conflict("There are no changes to publish.");
    if (!check.canPublish) {
      throw new ApiError(422, "validation_error", "Fix these problems before publishing",
        check.errors.map((e) => ({ path: `${e.section}${e.id ? `.${e.id}` : ""}`, message: `${e.label}: ${e.message}` })));
    }

    const { data, error } = scope === "organisation"
      ? await ctx.supabase.rpc("publish_shared_knowledge", { p_organisation_id: ctx.organisationId, p_note: note ?? null })
      : await ctx.supabase.rpc("publish_knowledge", { p_practice_id: ctx.practiceId, p_note: note ?? null });
    if (error) {
      if (error.code === "23514") throw new ApiError(422, "validation_error", "One of your changes is not allowed. Nothing was published.", [{ path: "publish", message: error.message }]);
      if (error.code === "42501") throw forbidden("You do not have permission to publish.");
      throw error;
    }
    return ok({ published: true, scope, ...(data as object), warnings: check.warnings });
  });
}
