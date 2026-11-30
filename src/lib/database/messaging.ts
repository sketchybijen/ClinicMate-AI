import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { IngestStore } from "@/lib/whatsapp/ingest";
import type { DeliveryContext, DeliveryStore } from "@/lib/whatsapp/delivery";
import type { InboundContext, ProcessorStore } from "@/lib/conversation/processor";
import type { Job, JobStore } from "@/lib/jobs/worker";

/**
 * Supabase-backed stores. These run with the SERVICE ROLE client (RLS bypassed), so every
 * query filters by ids that came from verified server-side state, never from a browser.
 */
const must = <T extends { error: { message: string } | null }>(r: T): T => {
  if (r.error) throw new Error(r.error.message);
  return r;
};

export function createIngestStore(db: SupabaseClient): IngestStore {
  return {
    async findAccount(phoneNumberId) {
      const { data } = must(await db.from("whatsapp_accounts").select("practice_id, status").eq("phone_number_id", phoneNumberId).maybeSingle());
      return data ? { practiceId: data.practice_id, status: data.status } : null;
    },
    async ingestMessage(practiceId, e, raw) {
      const { data } = must(await db.rpc("ingest_inbound_message", {
        p_practice_id: practiceId, p_event_id: e.messageId, p_wa_id: e.waId, p_profile_name: e.profileName,
        p_wa_message_id: e.messageId, p_message_type: e.type, p_body: e.body, p_sent_at: e.timestamp.toISOString(), p_payload: raw,
      }));
      return { duplicate: Boolean(data?.duplicate), jobId: data?.job_id ?? null };
    },
    async recordStatus(practiceId, e, raw) {
      const { data } = must(await db.rpc("record_message_status", {
        p_practice_id: practiceId, p_wa_message_id: e.messageId, p_status: e.status, p_error: e.errorMessage, p_payload: raw,
      }));
      return { duplicate: Boolean(data?.duplicate) };
    },
  };
}

export function createDeliveryStore(db: SupabaseClient): DeliveryStore {
  return {
    async getContext(messageId): Promise<DeliveryContext | null> {
      const { data: m } = must(await db
        .from("messages")
        .select("id, practice_id, conversation_id, body, status, wa_message_id, conversations(last_inbound_at, patients(wa_id, opted_out))")
        .eq("id", messageId).eq("direction", "outbound").maybeSingle()
        .overrideTypes<{
          id: string; practice_id: string; conversation_id: string; body: string; status: string; wa_message_id: string | null;
          conversations: { last_inbound_at: string | null; patients: { wa_id: string; opted_out: boolean } | null } | null;
        }>());
      if (!m || !m.conversations?.patients) return null;

      const { data: acct } = must(await db
        .from("whatsapp_accounts").select("phone_number_id, access_token_encrypted, status")
        .eq("practice_id", m.practice_id).maybeSingle());

      return {
        id: m.id, practiceId: m.practice_id, conversationId: m.conversation_id, body: m.body, status: m.status,
        waMessageId: m.wa_message_id, recipient: m.conversations.patients.wa_id,
        optedOut: m.conversations.patients.opted_out, lastInboundAt: m.conversations.last_inbound_at,
        account: acct && acct.status !== "disconnected" ? { phoneNumberId: acct.phone_number_id, tokenEncrypted: acct.access_token_encrypted } : null,
      };
    },
    async markSent(messageId, waMessageId) {
      // Only advance from queued: a fast delivery receipt may already have moved it further.
      must(await db.from("messages").update({ wa_message_id: waMessageId, status: "sent", error: null }).eq("id", messageId).eq("status", "queued"));
      must(await db.from("messages").update({ wa_message_id: waMessageId }).eq("id", messageId).is("wa_message_id", null));
    },
    async markFailed(messageId, reason) {
      must(await db.from("messages").update({ status: "failed", error: reason.slice(0, 500) }).eq("id", messageId).in("status", ["queued", "sent"]));
    },
  };
}

export function createJobStore(db: SupabaseClient): JobStore {
  return {
    async claim(limit, jobId) {
      const { data } = must(await db.rpc("claim_jobs", { p_limit: limit, p_job_id: jobId ?? null }));
      return (data ?? []) as Job[];
    },
    async complete(jobId) {
      must(await db.from("jobs").update({ status: "completed", locked_at: null, last_error: null }).eq("id", jobId));
    },
    async fail(jobId, error, { runAt, dead }) {
      must(await db.from("jobs").update({
        status: dead ? "dead" : "failed", last_error: error, locked_at: null, run_at: runAt.toISOString(),
      }).eq("id", jobId));
    },
  };
}

export function createProcessorStore(db: SupabaseClient): ProcessorStore {
  return {
    async getInboundContext(messageId): Promise<InboundContext | null> {
      const { data: m } = must(await db
        .from("messages")
        .select("id, practice_id, conversation_id, direction, message_type, body, conversations(ai_paused, patient_id, channel, patients(opted_out))")
        .eq("id", messageId).maybeSingle()
        .overrideTypes<{
          id: string; practice_id: string; conversation_id: string; direction: string; message_type: string; body: string;
          conversations: { ai_paused: boolean; patient_id: string; channel: "whatsapp" | "email"; patients: { opted_out: boolean } | null } | null;
        }>());
      if (!m || !m.conversations) return null;

      const [settings, reply] = await Promise.all([
        db.from("practice_settings").select("ai_enabled").eq("practice_id", m.practice_id).maybeSingle(),
        db.from("messages").select("id", { count: "exact", head: true }).eq("in_reply_to", messageId).eq("sender_type", "ai"),
      ]);
      must(settings); must(reply);

      return {
        message: { id: m.id, direction: m.direction, type: m.message_type, body: m.body, practiceId: m.practice_id, conversationId: m.conversation_id },
        conversation: { aiPaused: m.conversations.ai_paused },
        aiEnabled: settings.data?.ai_enabled ?? false,
        optedOut: m.conversations.patients?.opted_out ?? false,
        alreadyReplied: (reply.count ?? 0) > 0,
        patientId: m.conversations.patient_id,
        channel: m.conversations.channel,
      };
    },
    async recordOptOut({ practiceId, patientId, messageId }) {
      // Append-only ledger entry; a database trigger then sets patients.opted_out, which every sender checks.
      must(await db.from("consent_records").insert({
        practice_id: practiceId, patient_id: patientId, purpose: "all_messages", channel: "all", status: "withdrawn",
        source: "stop_keyword", evidence: `Patient sent STOP on WhatsApp (message ${messageId})`,
      }));
    },
    async queueAiReply({ practiceId, conversationId, inReplyTo, body, meta, effects, asSuggestion }) {
      // One transaction: reply + collected fields + handover/pause + appointment request. Idempotent per inbound message.
      const { data } = must(await db.rpc("apply_ai_decision", {
        p_practice_id: practiceId, p_conversation_id: conversationId, p_in_reply_to: inReplyTo, p_body: body, p_ai_meta: meta ?? null,
        p_collected_fields: effects?.collectedFields ?? null,
        p_handoff_reason: effects?.handoff?.reason ?? null, p_handoff_details: effects?.handoff?.details ?? null,
        p_appointment: effects?.appointment ?? null,
        // Sensitive handovers pause the AI; "information not available" ones do not.
        p_pause_ai: effects?.handoff?.pauseAi ?? true,
        p_as_suggestion: asSuggestion ?? false,
      }));
      return { duplicate: Boolean(data?.duplicate), jobId: data?.job_id ?? null };
    },
  };
}

/** Queue a staff-written message (manual reply). Validates the conversation belongs to the practice in SQL. */
export async function queueStaffMessage(db: SupabaseClient, input: { practiceId: string; conversationId: string; body: string; userId: string }) {
  const { data } = must(await db.rpc("queue_outbound_message", {
    p_practice_id: input.practiceId, p_conversation_id: input.conversationId, p_body: input.body,
    p_sender_type: "staff", p_in_reply_to: null, p_sent_by: input.userId, p_ai_meta: null,
  }));
  return { messageId: data.message_id as string, jobId: data.job_id as string };
}

/** A marketing message: the consent check and the queueing happen in one database step (queue_marketing_message). */
export async function queueMarketingMessage(db: SupabaseClient, input: { practiceId: string; conversationId: string; body: string; userId: string }) {
  const { data } = must(await db.rpc("queue_marketing_message", {
    p_practice_id: input.practiceId, p_conversation_id: input.conversationId, p_body: input.body, p_sent_by: input.userId,
  }));
  return { messageId: data.message_id as string, jobId: data.job_id as string };
}

/** Which channel a queued outbound message belongs to (decides how it is delivered). */
export async function messageChannel(db: SupabaseClient, messageId: string): Promise<"whatsapp" | "email" | null> {
  const { data } = must(await db.from("messages").select("conversations(channel)").eq("id", messageId).maybeSingle()
    .overrideTypes<{ conversations: { channel: "whatsapp" | "email" } | null }>());
  return data?.conversations?.channel ?? null;
}
