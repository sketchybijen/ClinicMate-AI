import { ok, toErrorResponse } from "@/lib/api/response";
import { requireCronSecret } from "@/lib/api/cron";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

/** GET /api/cron/purge — daily data-retention sweep (see purge_expired_data in the database). */
export async function GET(req: Request) {
  try {
    requireCronSecret(req);
    const { data, error } = await createSupabaseAdminClient().rpc("purge_expired_data");
    if (error) throw error;
    return ok(data);
  } catch (err) {
    return toErrorResponse(err);
  }
}
