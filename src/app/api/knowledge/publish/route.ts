import { requirePracticeContext } from "@/lib/api/auth";
import { ApiError, conflict } from "@/lib/api/errors";
import { ok, toErrorResponse } from "@/lib/api/response";
import { loadKnowledgeState } from "@/lib/knowledge/state";
import { validateKnowledge } from "@/lib/knowledge/validate";

export const dynamic = "force-dynamic";

/**
 * POST /api/knowledge/publish — make every pending change available to the AI receptionist.
 * Validates first (errors block, warnings are returned); then one database transaction promotes
 * everything, and any database rule violation aborts the whole publish with nothing changed.
 */
export async function POST() {
  try {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "knowledge.publish" });
    const { effective, publish } = await loadKnowledgeState(supabase, practiceId);
    if (publish.pending.total === 0) throw conflict("There are no changes to publish.");

    const check = validateKnowledge(effective);
    if (!check.canPublish) {
      throw new ApiError(422, "validation_error", "Fix these problems before publishing", check.errors.map((e) => ({ path: `${e.section}${e.id ? `.${e.id}` : ""}`, message: `${e.label}: ${e.message}` })));
    }

    const { data, error } = await supabase.rpc("publish_knowledge", { p_practice_id: practiceId });
    if (error) {
      if (error.code === "23514") throw new ApiError(422, "validation_error", "One of your changes is not allowed. Nothing was published.", [{ path: "publish", message: error.message }]);
      if (error.code === "42501") throw new ApiError(403, "forbidden", "Only the owner or an admin can publish.");
      throw error;
    }
    return ok({ published: true, ...(data as object), warnings: check.warnings });
  } catch (err) {
    return toErrorResponse(err);
  }
}
