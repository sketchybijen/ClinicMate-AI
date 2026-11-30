import { requirePracticeContext } from "@/lib/api/auth";
import { ApiError, notFound } from "@/lib/api/errors";
import { handle, uuidParam } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { suggestionResolveSchema } from "@/lib/validation/inbox";

export const dynamic = "force-dynamic";

/** POST /api/suggestions/[id]/resolve {status: "used" | "dismissed"}. Needs conversations.reply. */
export async function POST(req: Request, ctx: RouteContext<"/api/suggestions/[id]/resolve">) {
  return handle(async () => {
    const { supabase } = await requirePracticeContext({ permission: "conversations.reply" });
    const id = uuidParam((await ctx.params).id);
    const { status } = suggestionResolveSchema.parse(await readJson(req));
    const { data, error } = await supabase.rpc("resolve_message_suggestion", { p_id: id, p_status: status });
    if (error) {
      if (error.code === "42501") throw notFound("Suggestion not found");
      if (error.code === "22023") throw new ApiError(422, "validation_error", error.message);
      throw error;
    }
    return ok(data);
  });
}
