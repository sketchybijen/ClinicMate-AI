import { requirePracticeContext } from "@/lib/api/auth";
import { handle, uuidParam } from "@/lib/api/route";
import { ok } from "@/lib/api/response";
import { getServiceDto } from "@/lib/database/knowledge";
import { changeStatus, knowledgeCtx } from "../../../knowledge/_shared";

export const dynamic = "force-dynamic";

/** POST /api/services/[id]/unarchive — restores as a DRAFT; publish to put it back in use. */
export function POST(_req: Request, ctx: RouteContext<"/api/services/[id]/unarchive">) {
  return handle(async () => {
    const c = await requirePracticeContext({ permission: "knowledge.edit" });
    const id = uuidParam((await ctx.params).id);
    await changeStatus(c.supabase, c, "service", id, "draft");
    return ok(await getServiceDto(c.supabase, knowledgeCtx(c), id));
  });
}
