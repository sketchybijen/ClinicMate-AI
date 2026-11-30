import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { EmailDeliveryContext, EmailDeliveryStore } from "@/lib/email/delivery";

function must<T>(r: { data: T; error: { message: string } | null }): T {
  if (r.error) throw new Error(r.error.message);
  return r.data;
}

/** Everything the email sender needs, read with the service role (the job queue acts for the practice). */
export function createEmailDeliveryStore(db: SupabaseClient): EmailDeliveryStore {
  return {
    async getContext(messageId): Promise<EmailDeliveryContext | null> {
      const m = must(await db.from("messages").select("id, practice_id, conversation_id, body, status, email_message_id, conversations(subject, patient_id)")
        .eq("id", messageId).eq("direction", "outbound").maybeSingle()
        .overrideTypes<{ id: string; practice_id: string; conversation_id: string; body: string; status: string; email_message_id: string | null; conversations: { subject: string | null; patient_id: string } | null }>());
      if (!m?.conversations) return null;
      const patientId = m.conversations.patient_id;
      const [acct, contact, withdrawn, last] = await Promise.all([
        db.from("email_accounts").select("from_name, from_email, reply_to, domain_status, status").eq("practice_id", m.practice_id).maybeSingle(),
        db.from("patient_contacts").select("value").eq("patient_id", patientId).eq("kind", "email").is("invalid_at", null).order("is_primary", { ascending: false }).order("created_at").limit(1).maybeSingle(),
        db.rpc("consent_status", { p_patient_id: patientId, p_purpose: "service_messages", p_channel: "email" }),
        db.from("messages").select("email_message_id").eq("conversation_id", m.conversation_id).eq("direction", "inbound").not("email_message_id", "is", null).order("created_at", { ascending: false }).limit(1).maybeSingle(),
      ]);
      const a = must(acct) as { from_name: string; from_email: string; reply_to: string | null; domain_status: string; status: string } | null;
      return {
        id: m.id, practiceId: m.practice_id, status: m.status, emailMessageId: m.email_message_id, body: m.body, subject: m.conversations.subject,
        recipient: (must(contact) as { value: string } | null)?.value ?? null,
        serviceEmailWithdrawn: must(withdrawn) === "withdrawn",
        inReplyTo: (must(last) as { email_message_id: string } | null)?.email_message_id ?? null,
        account: a ? { fromName: a.from_name, fromEmail: a.from_email, replyTo: a.reply_to, domainStatus: a.domain_status, status: a.status } : null,
      };
    },
    async markSent(messageId, emailMessageId) {
      must(await db.from("messages").update({ email_message_id: emailMessageId, status: "sent", error: null }).eq("id", messageId).eq("status", "queued"));
      must(await db.from("messages").update({ email_message_id: emailMessageId }).eq("id", messageId).is("email_message_id", null));
    },
    async markFailed(messageId, reason) {
      must(await db.from("messages").update({ status: "failed", error: reason.slice(0, 500) }).eq("id", messageId).in("status", ["queued", "sent"]));
    },
  };
}
