import { requirePracticeContext } from "@/lib/api/auth";
import { notFound } from "@/lib/api/errors";
import { handle, parseQuery, uuidParam } from "@/lib/api/route";
import { ok } from "@/lib/api/response";
import { getConversationDetail } from "@/lib/database/inbox";
import { messagesQuery } from "@/lib/validation/inbox";

export const dynamic = "force-dynamic";

/** GET /api/conversations/[id] — one conversation with its messages, notes, pending suggestion and reply state. */
export async function GET(req: Request, ctx: RouteContext<"/api/conversations/[id]">) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "conversations.view" });
    const id = uuidParam((await ctx.params).id);
    const q = parseQuery(messagesQuery, req.url);
    const detail = await getConversationDetail(supabase, practiceId, id, q);
    if (!detail) throw notFound("Conversation not found");
    return ok(detail);
  });
}
