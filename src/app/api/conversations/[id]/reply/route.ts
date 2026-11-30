import { requirePracticeContext } from "@/lib/api/auth";
import { ApiError, notFound } from "@/lib/api/errors";
import { ok, readJson, toErrorResponse } from "@/lib/api/response";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { queueMarketingMessage, queueStaffMessage } from "@/lib/database/messaging";
import { runPendingJobs } from "@/lib/jobs/run";
import { isWithinServiceWindow } from "@/lib/whatsapp/window";
import { isMockMessageId } from "@/lib/whatsapp/client";
import { isMockEmailId } from "@/lib/email/client";
import { replyV2Schema } from "@/lib/validation/inbox";
import { uuidSchema } from "@/lib/validation/whatsapp";

export const dynamic = "force-dynamic";

/**
 * POST /api/conversations/[id]/reply — a staff member replies to a patient, on the conversation's own
 * channel (WhatsApp or email).
 *
 * The conversation is loaded through the user's own session (RLS), so a user can only reply in their
 * practice's conversations. Every refusal happens BEFORE anything is queued, so staff get an
 * immediate, clear answer instead of a silently failed message:
 *   both       patient opted out / withdrew service messages
 *   WhatsApp   outside the 24-hour window
 *   email      no verified sending address, or no valid address on file for the patient
 *   marketing  a marketing template needs a recorded marketing consent for the channel (can_contact); the
 *              send is queued by queue_marketing_message, which checks again inside the same transaction
 * The assistant never sends email itself; this route is how a person sends (or approves) it.
 */
export async function POST(req: Request, ctx: RouteContext<"/api/conversations/[id]/reply">) {
  try {
    const { supabase, practiceId, user } = await requirePracticeContext({ permission: "conversations.reply" });
    const parsedId = uuidSchema.safeParse((await ctx.params).id);
    if (!parsedId.success) throw notFound("Conversation not found");
    const { body, templateId, suggestionId } = replyV2Schema.parse(await readJson(req));

    const { data: conv, error } = await supabase
      .from("conversations")
      .select("id, channel, patient_id, last_inbound_at, patients(opted_out)")
      .eq("id", parsedId.data).eq("practice_id", practiceId).maybeSingle()
      .overrideTypes<{ id: string; channel?: "whatsapp" | "email"; patient_id?: string; last_inbound_at: string | null; patients: { opted_out: boolean } | null }>();
    if (error) throw error;
    if (!conv) throw notFound("Conversation not found");
    const channel = conv.channel ?? "whatsapp";

    if (conv.patients?.opted_out) {
      throw new ApiError(409, "opted_out", "This patient has opted out of messages.");
    }

    let marketing = false;
    if (templateId) {
      const { data: tpl, error: tplError } = await supabase.from("message_templates").select("category, channel, is_active").eq("practice_id", practiceId).eq("id", templateId).maybeSingle();
      if (tplError) throw tplError;
      if (!tpl || !tpl.is_active) throw new ApiError(422, "validation_error", "That template is not available");
      marketing = tpl.category === "marketing";
      if (tpl.channel !== "any" && tpl.channel !== channel) throw new ApiError(422, "validation_error", `That template is for ${tpl.channel}, not ${channel}`);
    }

    if (channel === "whatsapp") {
      if (!isWithinServiceWindow(conv.last_inbound_at)) {
        throw new ApiError(409, "window_closed",
          "WhatsApp only allows free-form replies within 24 hours of the patient's last message. Wait for them to message again.");
      }
    } else {
      const [{ data: account, error: accountError }, { data: contacts, error: contactError }, { data: consent, error: consentError }] = await Promise.all([
        supabase.from("email_accounts").select("domain_status, status").eq("practice_id", practiceId).maybeSingle(),
        supabase.from("patient_contacts").select("id").eq("patient_id", conv.patient_id as string).eq("kind", "email").is("invalid_at", null).limit(1),
        supabase.rpc("consent_status", { p_patient_id: conv.patient_id as string, p_purpose: "service_messages", p_channel: "email" }),
      ]);
      if (accountError) throw accountError;
      if (contactError) throw contactError;
      if (consentError) throw consentError;
      if (consent === "withdrawn") throw new ApiError(409, "opted_out", "This patient has asked not to be emailed (or reported our email as spam).");
      if (!account || account.status === "disconnected") throw new ApiError(409, "email_not_configured", "Email is not set up for this practice. Set it up in Settings > Email.");
      if (account.domain_status !== "verified") throw new ApiError(409, "email_not_verified", "The sending address has not been verified yet. Check it in Settings > Email.");
      if (!contacts?.length) throw new ApiError(409, "no_valid_email", "There is no valid email address on file for this patient.");
    }

    if (marketing) {
      const { data: check, error: checkError } = await supabase.rpc("can_contact", { p_patient_id: conv.patient_id as string, p_channel: channel, p_purpose: "marketing" });
      if (checkError) throw checkError;
      const verdict = (check ?? {}) as { allowed?: boolean; reason?: string | null };
      if (!verdict.allowed) {
        if (verdict.reason === "opted_out" || verdict.reason === "consent_withdrawn") throw new ApiError(409, "opted_out", "This patient has withdrawn consent to marketing messages.");
        throw new ApiError(422, "marketing_blocked", verdict.reason === "no_contact"
          ? "There is no usable contact detail for this patient on this channel."
          : `This patient has not agreed to marketing messages by ${channel}. Record their consent on their profile first (imported contact details are not consent).`);
      }
    }

    const db = createSupabaseAdminClient();
    const queue = marketing ? queueMarketingMessage : queueStaffMessage;
    const { messageId, jobId } = await queue(db, { practiceId, conversationId: conv.id, body, userId: user.id });
    // Try to deliver right now so the caller sees the real outcome; a retryable failure stays queued.
    await runPendingJobs({ jobId, limit: 1 });
    if (suggestionId) await supabase.rpc("resolve_message_suggestion", { p_id: suggestionId, p_status: "used" });   // best effort

    const { data: message, error: readError } = await db.from("messages").select("id, status, error, wa_message_id, email_message_id").eq("id", messageId).single();
    if (readError) throw readError;
    return ok({ messageId: message.id, status: message.status, error: message.error, simulated: isMockMessageId(message.wa_message_id) || isMockEmailId(message.email_message_id) }, 201);
  } catch (err) {
    return toErrorResponse(err);
  }
}
