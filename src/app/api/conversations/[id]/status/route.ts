import { requirePracticeContext } from "@/lib/api/auth";
import { notFound } from "@/lib/api/errors";
import { handle, uuidParam } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { conversationStatusSchema } from "@/lib/validation/inbox";

export const dynamic = "force-dynamic";

/** POST /api/conversations/[id]/status {status: "open" | "closed"}. Needs conversations.manage. */
export async function POST(req: Request, ctx: RouteContext<"/api/conversations/[id]/status">) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "conversations.manage" });
    const id = uuidParam((await ctx.params).id);
    const { status } = conversationStatusSchema.parse(await readJson(req));
    const { data, error } = await supabase.from("conversations").update({ status }).eq("practice_id", practiceId).eq("id", id).select("id");
    if (error) throw error;
    if (!data?.length) throw notFound("Conversation not found");
    return ok({ status });
  });
}
