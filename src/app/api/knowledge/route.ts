import { requireSalonContext } from "@/lib/api/auth";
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
    const { supabase, salonId, role } = await requireSalonContext();
    const { effective, ...state } = await loadKnowledgeState(supabase, salonId);
    const check = validateKnowledge(effective);
    return ok({ ...state, role, canEdit: role === "owner" || role === "admin", validation: { errors: check.errors, warnings: check.warnings, canPublish: check.canPublish } });
  } catch (err) {
    return toErrorResponse(err);
  }
}
