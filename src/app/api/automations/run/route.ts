import { requirePracticeContext } from "@/lib/api/auth";
import { handle } from "@/lib/api/route";
import { ok } from "@/lib/api/response";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/**
 * POST /api/automations/run — "check now" for the signed-in user's own practice (automations.manage).
 * The practice comes from the session, never from the request. Creates follow-up tasks only; idempotent.
 */
export function POST() {
  return handle(async () => {
    const { practiceId } = await requirePracticeContext({ permission: "automations.manage" });
    const { data, error } = await createSupabaseAdminClient().rpc("run_automations", { p_practice_id: practiceId });
    if (error) throw error;
    return ok(data);
  });
}
