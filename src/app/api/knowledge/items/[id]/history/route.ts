import { requirePracticeContext } from "@/lib/api/auth";
import { handle, uuidParam } from "@/lib/api/route";
import { historyResponse } from "../../../_shared";

export const dynamic = "force-dynamic";

/** GET /api/knowledge/items/[id]/history — every published version, newest first, with who published it. */
export function GET(_req: Request, ctx: RouteContext<"/api/knowledge/items/[id]/history">) {
  return handle(async () => {
    const c = await requirePracticeContext({ permission: "knowledge.view" });
    return historyResponse(c.supabase, c, "item", uuidParam((await ctx.params).id));
  });
}
