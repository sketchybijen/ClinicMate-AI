import { requirePracticeContext } from "@/lib/api/auth";
import { handle, uuidParam } from "@/lib/api/route";
import { readJson } from "@/lib/api/response";
import { restoreVersion } from "../../../_shared";

export const dynamic = "force-dynamic";

/** POST /api/knowledge/items/[id]/restore { versionNo } — copies that version into the DRAFT. Nothing changes for patients until it is published. */
export function POST(req: Request, ctx: RouteContext<"/api/knowledge/items/[id]/restore">) {
  return handle(async () => {
    const c = await requirePracticeContext({ permission: "knowledge.edit" });
    return restoreVersion(c.supabase, c, "item", uuidParam((await ctx.params).id), await readJson(req));
  });
}
