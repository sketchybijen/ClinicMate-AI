import { requirePracticeContext } from "@/lib/api/auth";
import { forbidden } from "@/lib/api/errors";
import { handle, uuidParam } from "@/lib/api/route";
import { ok } from "@/lib/api/response";
import { can } from "@/lib/auth/permissions";
import { getItemDto } from "@/lib/database/knowledge";
import { changeStatus, knowledgeCtx } from "../../../_shared";

export const dynamic = "force-dynamic";

/** POST /api/knowledge/items/[id]/unarchive — restores as a DRAFT; it must be published again before the assistant uses it. */
export function POST(_req: Request, ctx: RouteContext<"/api/knowledge/items/[id]/unarchive">) {
  return handle(async () => {
    const c = await requirePracticeContext();
    if (!can(c, "knowledge.edit") && !can(c, "organisation.manage")) throw forbidden("Your role cannot restore knowledge.");
    const id = uuidParam((await ctx.params).id);
    await changeStatus(c.supabase, c, "item", id, "draft");
    return ok(await getItemDto(c.supabase, knowledgeCtx(c), id));
  });
}
