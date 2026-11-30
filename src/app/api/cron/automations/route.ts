import { ok, toErrorResponse } from "@/lib/api/response";
import { requireCronSecret } from "@/lib/api/cron";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** GET /api/cron/automations — runs every practice's follow-up rules (tasks only; idempotent). */
export async function GET(req: Request) {
  try {
    requireCronSecret(req);
    const { data, error } = await createSupabaseAdminClient().rpc("run_automations", { p_practice_id: null });
    if (error) throw error;
    return ok(data);
  } catch (err) {
    return toErrorResponse(err);
  }
}
