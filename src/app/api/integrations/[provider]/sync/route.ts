import { requirePracticeContext } from "@/lib/api/auth";
import { ApiError, notFound } from "@/lib/api/errors";
import { handle } from "@/lib/api/route";
import { ok } from "@/lib/api/response";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { INTEGRATION_PROVIDERS } from "@/lib/integrations/adapter";
import { loadIntegration, syncIntegration } from "@/lib/integrations/sync";
import { runPendingJobs } from "@/lib/jobs/run";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST /api/integrations/[provider]/sync — fetch what changed and stage it (integrations.manage).
 *
 * The records go through the same duplicate-safe intake as a CSV import: certain matches are linked,
 * uncertain ones wait in the review queue, and nothing staff have entered is overwritten. The sync
 * never writes back to the other system.
 */
export function POST(_req: Request, ctx: RouteContext<"/api/integrations/[provider]/sync">) {
  return handle(async () => {
    const { practiceId, user } = await requirePracticeContext({ permission: "integrations.manage" });
    const provider = (await ctx.params).provider;
    if (!(INTEGRATION_PROVIDERS as readonly string[]).includes(provider)) throw notFound("Unknown system");

    const admin = createSupabaseAdminClient();
    const row = await loadIntegration(admin, practiceId, provider);
    if (!row) throw notFound("Connection not found");

    const result = await syncIntegration(admin, row, { startedBy: user.id });
    if (result.outcome === "failed") throw new ApiError(422, "sync_failed", result.message ?? "The sync failed");
    if (result.runId) await runPendingJobs({ limit: 1 });
    return ok(result);
  });
}
