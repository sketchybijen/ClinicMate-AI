import { requirePracticeContext } from "@/lib/api/auth";
import { notFound } from "@/lib/api/errors";
import { ok, toErrorResponse } from "@/lib/api/response";
import { uuidSchema } from "@/lib/validation/whatsapp";

export const dynamic = "force-dynamic";

/**
 * POST /api/conversations/[id]/pause — staff stop the AI answering this conversation.
 * Runs under the caller's session, so RLS limits it to their own practice's conversations.
 */
export async function POST(_req: Request, ctx: RouteContext<"/api/conversations/[id]/pause">) {
  try {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "conversations.manage" });
    const id = uuidSchema.safeParse((await ctx.params).id);
    if (!id.success) throw notFound("Conversation not found");

    const { data, error } = await supabase
      .from("conversations")
      .update({ ai_paused: true, ai_paused_reason: "manual" })
      .eq("id", id.data).eq("practice_id", practiceId)
      .select("id").maybeSingle();
    if (error) throw error;
    if (!data) throw notFound("Conversation not found");
    return ok({ conversationId: data.id, aiPaused: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
