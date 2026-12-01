import { ok, toErrorResponse } from "@/lib/api/response";
import { requireCronSecret } from "@/lib/api/cron";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { syncIntegration, type IntegrationRow } from "@/lib/integrations/sync";
import { runPendingJobs } from "@/lib/jobs/run";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/cron/sync — the daily pull from every connected practice management system.
 * One failing connection is recorded against that practice and never stops the others.
 */
export async function GET(req: Request) {
  try {
    requireCronSecret(req);
    const db = createSupabaseAdminClient();
    const { data, error } = await db.from("integrations")
      .select("id, practice_id, provider, status, settings, credentials_encrypted, sync_patients, last_sync_at")
      .eq("status", "connected").eq("sync_patients", true).limit(200)
      .overrideTypes<IntegrationRow[]>();
    if (error) throw error;

    let started = 0; let nothing = 0; let failed = 0;
    for (const row of data ?? []) {
      const result = await syncIntegration(db, row, { startedBy: null });
      if (result.outcome === "started") started += 1;
      else if (result.outcome === "nothing") nothing += 1;
      else failed += 1;
    }
    const jobs = started > 0 ? await runPendingJobs({ limit: 50 }) : { ran: 0 };
    return ok({ connections: (data ?? []).length, started, nothing, failed, jobs });
  } catch (err) {
    return toErrorResponse(err);
  }
}
