import { requirePracticeContext } from "@/lib/api/auth";
import { handle, uuidParam } from "@/lib/api/route";
import { readJson } from "@/lib/api/response";
import { restoreVersion } from "../../../knowledge/_shared";

export const dynamic = "force-dynamic";

/** POST /api/locations/[id]/restore { versionNo } — copies that version of the details into the DRAFT (not live). */
export function POST(req: Request, ctx: RouteContext<"/api/locations/[id]/restore">) {
  return handle(async () => {
    const c = await requirePracticeContext({ permission: "locations.manage" });
    return restoreVersion(c.supabase, c, "location", uuidParam((await ctx.params).id), await readJson(req));
  });
}
