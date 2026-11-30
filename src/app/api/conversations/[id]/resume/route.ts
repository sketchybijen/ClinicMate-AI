import { requirePracticeContext } from "@/lib/api/auth";
import { notFound } from "@/lib/api/errors";
import { ok, toErrorResponse } from "@/lib/api/response";
import { uuidSchema } from "@/lib/validation/whatsapp";

export const dynamic = "force-dynamic";

/**
 * POST /api/conversations/[id]/resume — staff hand the conversation back to the AI.
 * Any open handover on it is marked resolved by the staff member, so it stops showing as outstanding.
 */
export async function POST(_req: Request, ctx: RouteContext<"/api/conversations/[id]/resume">) {
  try {
    const { supabase, practiceId, user } = await requirePracticeContext({ permission: "conversations.manage" });
    const id = uuidSchema.safeParse((await ctx.params).id);
    if (!id.success) throw notFound("Conversation not found");

    const { data, error } = await supabase
      .from("conversations")
      .update({ ai_paused: false, ai_paused_reason: null })
      .eq("id", id.data).eq("practice_id", practiceId)
      .select("id").maybeSingle();
    if (error) throw error;
    if (!data) throw notFound("Conversation not found");

    const { data: resolved, error: handoffError } = await supabase
      .from("handoffs")
      .update({ status: "resolved", resolved_by: user.id, resolved_at: new Date().toISOString() })
      .eq("conversation_id", data.id).eq("practice_id", practiceId).eq("status", "open")
      .select("id");
    if (handoffError) throw handoffError;

    return ok({ conversationId: data.id, aiPaused: false, handoffsResolved: resolved?.length ?? 0 });
  } catch (err) {
    return toErrorResponse(err);
  }
}
