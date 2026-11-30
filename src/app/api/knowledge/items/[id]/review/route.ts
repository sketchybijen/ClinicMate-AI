import { requirePracticeContext } from "@/lib/api/auth";
import { forbidden, notFound } from "@/lib/api/errors";
import { handle, uuidParam } from "@/lib/api/route";
import { ok } from "@/lib/api/response";
import { getItemDto } from "@/lib/database/knowledge";
import { invalid } from "@/app/api/patients/_shared";
import { knowledgeCtx, rethrowKnowledge } from "../../../_shared";

export const dynamic = "force-dynamic";

/**
 * POST /api/knowledge/items/[id]/review — a clinician confirms the PUBLISHED wording of a clinical
 * (quote-only) item. Until then the assistant does not use it. Changing the wording and publishing
 * again clears the review.
 */
export function POST(_req: Request, ctx: RouteContext<"/api/knowledge/items/[id]/review">) {
  return handle(async () => {
    const c = await requirePracticeContext({ permission: "knowledge.clinical_review" });
    const id = uuidParam((await ctx.params).id);
    const { error } = await c.supabase.rpc("review_knowledge_item", { p_item_id: id });
    if (error) {
      if (error.code === "22023") throw invalid(error.message);
      if (error.code === "42501") throw forbidden("You cannot review this item.");
      rethrowKnowledge(error);
    }
    const item = await getItemDto(c.supabase, knowledgeCtx(c), id);
    if (!item) throw notFound("Knowledge item not found");
    return ok(item);
  });
}

