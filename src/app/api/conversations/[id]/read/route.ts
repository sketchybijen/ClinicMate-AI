import { requirePracticeContext } from "@/lib/api/auth";
import { notFound } from "@/lib/api/errors";
import { handle, uuidParam } from "@/lib/api/route";
import { ok } from "@/lib/api/response";

export const dynamic = "force-dynamic";

/** POST /api/conversations/[id]/read — clears the unread counter. Needs conversations.manage. */
export async function POST(_req: Request, ctx: RouteContext<"/api/conversations/[id]/read">) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "conversations.manage" });
    const id = uuidParam((await ctx.params).id);
    const { data, error } = await supabase.from("conversations").update({ unread_count: 0 }).eq("practice_id", practiceId).eq("id", id).select("id");
    if (error) throw error;
    if (!data?.length) throw notFound("Conversation not found");
    return ok({ unreadCount: 0 });
  });
}
