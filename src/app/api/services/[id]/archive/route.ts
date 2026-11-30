import { requirePracticeContext } from "@/lib/api/auth";
import { handle, uuidParam } from "@/lib/api/route";
import { ok } from "@/lib/api/response";
import { getServiceDto } from "@/lib/database/knowledge";
import { changeStatus, knowledgeCtx } from "../../../knowledge/_shared";

export const dynamic = "force-dynamic";

/** POST /api/services/[id]/archive — immediate: the assistant stops quoting it at once. */
export function POST(_req: Request, ctx: RouteContext<"/api/services/[id]/archive">) {
  return handle(async () => {
    const c = await requirePracticeContext({ permission: "knowledge.edit" });
    const id = uuidParam((await ctx.params).id);
    await changeStatus(c.supabase, c, "service", id, "archived");
    return ok(await getServiceDto(c.supabase, knowledgeCtx(c), id));
  });
}
