import { requirePracticeContext } from "@/lib/api/auth";
import { can } from "@/lib/auth/permissions";
import { ok, toErrorResponse } from "@/lib/api/response";
import { loadKnowledgeState } from "@/lib/knowledge/state";
import { validateKnowledge } from "@/lib/knowledge/validate";

export const dynamic = "force-dynamic";

/**
 * GET /api/knowledge — the whole Knowledge Centre in one read: business information, policies,
 * services, FAQs and custom information as they WOULD be if published now (pending edits applied),
 * what is waiting to be published, and any problems that would block or warn at publish time.
 */
export async function GET() {
  try {
    const ctx = await requirePracticeContext({ permission: "knowledge.view" });
    const { supabase, practiceId, role } = ctx;
    const { effective, ...state } = await loadKnowledgeState(supabase, practiceId);
    const check = validateKnowledge(effective);
    return ok({ ...state, role, canEdit: can(ctx, "knowledge.edit"), canPublish: can(ctx, "knowledge.publish"), validation: { errors: check.errors, warnings: check.warnings, canPublish: check.canPublish } });
  } catch (err) {
    return toErrorResponse(err);
  }
}
