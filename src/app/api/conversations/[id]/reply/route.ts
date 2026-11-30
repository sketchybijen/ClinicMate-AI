import { requirePracticeContext } from "@/lib/api/auth";
import { ApiError, notFound } from "@/lib/api/errors";
import { ok, readJson, toErrorResponse } from "@/lib/api/response";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { queueStaffMessage } from "@/lib/database/messaging";
import { runPendingJobs } from "@/lib/jobs/run";
import { isWithinServiceWindow } from "@/lib/whatsapp/window";
import { replySchema, uuidSchema } from "@/lib/validation/whatsapp";

export const dynamic = "force-dynamic";

/**
 * POST /api/conversations/[id]/reply — a staff member sends a WhatsApp message to the customer.
 *
 * The conversation is loaded through the user's own session (RLS), so a user can only reply
 * in their practice's conversations. The window and opt-out checks run before anything is queued,
 * giving staff an immediate, clear refusal instead of a silently failed message.
 */
export async function POST(req: Request, ctx: RouteContext<"/api/conversations/[id]/reply">) {
  try {
    const { supabase, practiceId, user } = await requirePracticeContext({ permission: "conversations.reply" });
    const parsedId = uuidSchema.safeParse((await ctx.params).id);
    if (!parsedId.success) throw notFound("Conversation not found");
    const { body } = replySchema.parse(await readJson(req));

    const { data: conv, error } = await supabase
      .from("conversations")
      .select("id, last_inbound_at, patients(opted_out)")
      .eq("id", parsedId.data).eq("practice_id", practiceId).maybeSingle()
      .overrideTypes<{ id: string; last_inbound_at: string | null; patients: { opted_out: boolean } | null }>();
    if (error) throw error;
    if (!conv) throw notFound("Conversation not found");

    if (conv.patients?.opted_out) {
      throw new ApiError(409, "opted_out", "This customer has opted out of messages.");
    }
    if (!isWithinServiceWindow(conv.last_inbound_at)) {
      throw new ApiError(409, "window_closed",
        "WhatsApp only allows free-form replies within 24 hours of the customer's last message. Wait for them to message again.");
    }

    const db = createSupabaseAdminClient();
    const { messageId, jobId } = await queueStaffMessage(db, { practiceId, conversationId: conv.id, body, userId: user.id });
    // Try to deliver right now so the caller sees the real outcome; a retryable failure stays queued.
    await runPendingJobs({ jobId, limit: 1 });

    const { data: message, error: readError } = await db.from("messages").select("id, status, error, wa_message_id").eq("id", messageId).single();
    if (readError) throw readError;
    return ok({ messageId: message.id, status: message.status, error: message.error, simulated: Boolean(message.wa_message_id?.startsWith("wamid.MOCK.")) }, 201);
  } catch (err) {
    return toErrorResponse(err);
  }
}
