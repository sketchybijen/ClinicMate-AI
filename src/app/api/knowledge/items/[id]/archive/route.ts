import { requirePracticeContext } from "@/lib/api/auth";
import { forbidden } from "@/lib/api/errors";
import { handle, uuidParam } from "@/lib/api/route";
import { ok } from "@/lib/api/response";
import { can } from "@/lib/auth/permissions";
import { getItemDto } from "@/lib/database/knowledge";
import { changeStatus, knowledgeCtx } from "../../../_shared";

export const dynamic = "force-dynamic";

/** POST /api/knowledge/items/[id]/archive — immediate: the assistant stops using it at once. */
export function POST(_req: Request, ctx: RouteContext<"/api/knowledge/items/[id]/archive">) {
  return handle(async () => {
    const c = await requirePracticeContext();
    if (!can(c, "knowledge.edit") && !can(c, "organisation.manage")) throw forbidden("Your role cannot archive knowledge.");
    const id = uuidParam((await ctx.params).id);
    await changeStatus(c.supabase, c, "item", id, "archived");
    return ok(await getItemDto(c.supabase, knowledgeCtx(c), id));
  });
}
