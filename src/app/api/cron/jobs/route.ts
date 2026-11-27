import { ok, toErrorResponse } from "@/lib/api/response";
import { requireCronSecret } from "@/lib/api/cron";
import { runPendingJobs } from "@/lib/jobs/run";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/cron/jobs — safety net for the job queue. Picks up jobs whose in-request
 * processing did not finish (crash, timeout) and retries failed jobs whose backoff elapsed.
 */
export async function GET(req: Request) {
  try {
    requireCronSecret(req);
    return ok(await runPendingJobs({ limit: 25 }));
  } catch (err) {
    return toErrorResponse(err);
  }
}
