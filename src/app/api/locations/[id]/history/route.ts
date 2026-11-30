import { requirePracticeContext } from "@/lib/api/auth";
import { handle, uuidParam } from "@/lib/api/route";
import { historyResponse } from "../../../knowledge/_shared";

export const dynamic = "force-dynamic";

/** GET /api/locations/[id]/history — every published version of the location's details, newest first. */
export function GET(_req: Request, ctx: RouteContext<"/api/locations/[id]/history">) {
  return handle(async () => {
    const c = await requirePracticeContext({ permission: "knowledge.view" });
    return historyResponse(c.supabase, c, "location", uuidParam((await ctx.params).id));
  });
}
