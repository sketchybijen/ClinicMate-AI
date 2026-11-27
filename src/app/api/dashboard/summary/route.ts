import { requireSalonContext } from "@/lib/api/auth";
import { ok, toErrorResponse } from "@/lib/api/response";
import { getDashboardSummary } from "@/lib/database/dashboard";

export const dynamic = "force-dynamic";

/** GET /api/dashboard/summary */
export async function GET() {
  try {
    const { supabase, salonId } = await requireSalonContext();
    return ok(await getDashboardSummary(supabase, salonId));
  } catch (err) {
    return toErrorResponse(err);
  }
}
