import { requirePracticeContext } from "@/lib/api/auth";
import { handle, uuidParam } from "@/lib/api/route";
import { readJson } from "@/lib/api/response";
import { restoreVersion } from "../../../knowledge/_shared";

export const dynamic = "force-dynamic";

/** POST /api/services/[id]/restore { versionNo } — copies that version into the DRAFT (not live). */
export function POST(req: Request, ctx: RouteContext<"/api/services/[id]/restore">) {
  return handle(async () => {
    const c = await requirePracticeContext({ permission: "knowledge.edit" });
    return restoreVersion(c.supabase, c, "service", uuidParam((await ctx.params).id), await readJson(req));
  });
}
