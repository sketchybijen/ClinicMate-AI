import { requirePracticeContext } from "@/lib/api/auth";
import { handle } from "@/lib/api/route";
import { ok } from "@/lib/api/response";
import { loadKnowledgeOverview } from "@/lib/database/knowledge";
import { knowledgeCtx } from "./_shared";

export const dynamic = "force-dynamic";

/**
 * GET /api/knowledge — the whole Knowledge Centre in one read: practice, categories, locations,
 * every item that applies to this practice (organisation-shared, practice-wide, location-specific),
 * services, publishing status and the checks a publish would run. Each item carries its LIVE values,
 * the values it WOULD have after publishing, and whether the assistant is using it (and why not).
 */
export function GET() {
  return handle(async () => {
    const ctx = await requirePracticeContext({ permission: "knowledge.view" });
    return ok(await loadKnowledgeOverview(ctx.supabase, knowledgeCtx(ctx)));
  });
}
