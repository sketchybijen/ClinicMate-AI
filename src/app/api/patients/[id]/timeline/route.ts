import { requirePracticeContext } from "@/lib/api/auth";
import { handle, parseQuery, uuidParam } from "@/lib/api/route";
import { ok } from "@/lib/api/response";
import { getTimeline } from "@/lib/database/patients";
import { timelineQuery } from "@/lib/validation/patients";
import { ensurePatient } from "../../_shared";

export const dynamic = "force-dynamic";

/** GET /api/patients/[id]/timeline?limit=&offset= — activity, newest first. What appears is filtered by RLS. */
export function GET(req: Request, ctx: RouteContext<"/api/patients/[id]/timeline">) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "patients.view" });
    const id = uuidParam((await ctx.params).id);
    const query = parseQuery(timelineQuery, req.url);
    await ensurePatient(supabase, practiceId, id);
    return ok(await getTimeline(supabase, id, query));
  });
}
