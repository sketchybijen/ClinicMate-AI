import { requirePracticeContext } from "@/lib/api/auth";
import { ok, toErrorResponse } from "@/lib/api/response";
import { getDashboardSummary } from "@/lib/database/dashboard";

export const dynamic = "force-dynamic";

/** GET /api/dashboard/summary */
export async function GET() {
  try {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "conversations.view" });
    return ok(await getDashboardSummary(supabase, practiceId));
  } catch (err) {
    return toErrorResponse(err);
  }
}
