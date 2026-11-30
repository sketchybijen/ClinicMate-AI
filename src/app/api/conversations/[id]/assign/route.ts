import { requirePracticeContext } from "@/lib/api/auth";
import { ApiError, notFound } from "@/lib/api/errors";
import { handle, uuidParam } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { assignSchema } from "@/lib/validation/inbox";

export const dynamic = "force-dynamic";

/** POST /api/conversations/[id]/assign {userId | null} — assign to a colleague or unassign. Needs conversations.manage. */
export async function POST(req: Request, ctx: RouteContext<"/api/conversations/[id]/assign">) {
  return handle(async () => {
    const { supabase } = await requirePracticeContext({ permission: "conversations.manage" });
    const id = uuidParam((await ctx.params).id);
    const { userId } = assignSchema.parse(await readJson(req));
    const { data, error } = await supabase.rpc("assign_conversation", { p_conversation_id: id, p_user_id: userId });
    if (error) {
      if (error.code === "42501") throw notFound("Conversation not found");
      if (error.code === "23514") throw new ApiError(422, "validation_error", "That person cannot work in this practice");
      throw error;
    }
    return ok(data);
  });
}
