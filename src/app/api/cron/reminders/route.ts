import { ok, toErrorResponse } from "@/lib/api/response";
import { requireCronSecret } from "@/lib/api/cron";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createReminderStore } from "@/lib/database/appointments";
import { runPendingJobs } from "@/lib/jobs/run";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/cron/reminders — queues reminders that are due, then runs the jobs (the reminder jobs create the
 * messages, a second pass sends them). Consent and channel rules are applied per patient inside the job.
 */
export async function GET(req: Request) {
  try {
    requireCronSecret(req);
    const queued = await createReminderStore(createSupabaseAdminClient()).enqueueDue();
    const first = await runPendingJobs({ limit: 100 });
    const second = await runPendingJobs({ limit: 100 });
    return ok({ ...queued, jobs: { first, second } });
  } catch (err) {
    return toErrorResponse(err);
  }
}
