import { requirePracticeContext } from "@/lib/api/auth";
import { handle, uuidParam } from "@/lib/api/route";
import { historyResponse } from "../../../knowledge/_shared";

export const dynamic = "force-dynamic";

/** GET /api/services/[id]/history — every published version (prices included), newest first. */
export function GET(_req: Request, ctx: RouteContext<"/api/services/[id]/history">) {
  return handle(async () => {
    const c = await requirePracticeContext({ permission: "knowledge.view" });
    return historyResponse(c.supabase, c, "service", uuidParam((await ctx.params).id));
  });
}
