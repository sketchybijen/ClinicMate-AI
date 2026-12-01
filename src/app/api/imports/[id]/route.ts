import { requirePracticeContext } from "@/lib/api/auth";
import { notFound } from "@/lib/api/errors";
import { handle, uuidParam } from "@/lib/api/route";
import { ok } from "@/lib/api/response";
import { getImportRun } from "@/lib/database/imports";

export const dynamic = "force-dynamic";

/** GET /api/imports/[id] — progress and result of one import (patients.import). */
export function GET(_req: Request, ctx: RouteContext<"/api/imports/[id]">) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "patients.import" });
    const run = await getImportRun(supabase, practiceId, uuidParam((await ctx.params).id));
    if (!run) throw notFound("Import not found");
    return ok(run);
  });
}
