import { requirePracticeContext } from "@/lib/api/auth";
import { forbidden } from "@/lib/api/errors";
import { handle } from "@/lib/api/route";
import { ok } from "@/lib/api/response";
import { can } from "@/lib/auth/permissions";
import { discardSchema } from "@/lib/validation/knowledge";
import { readOptionalJson, rethrowKnowledge } from "../_shared";

export const dynamic = "force-dynamic";

/**
 * POST /api/knowledge/discard { scope?: "practice" | "organisation" } — throw away every unpublished
 * change in that scope. Published content is untouched; archived content that was restored as a draft
 * goes back to the archive.
 */
export function POST(req: Request) {
  return handle(async () => {
    const ctx = await requirePracticeContext();
    const { scope } = discardSchema.parse(await readOptionalJson(req));
    if (scope === "organisation" ? !can(ctx, "organisation.manage") : !can(ctx, "knowledge.edit")) {
      throw forbidden(scope === "organisation" ? "Only an organisation owner can discard shared changes." : "Your role cannot discard changes.");
    }
    const { data, error } = scope === "organisation"
      ? await ctx.supabase.rpc("discard_shared_knowledge_drafts", { p_organisation_id: ctx.organisationId })
      : await ctx.supabase.rpc("discard_knowledge_drafts", { p_practice_id: ctx.practiceId });
    if (error) rethrowKnowledge(error);
    return ok({ discarded: true, scope, ...(data as object) });
  });
}
