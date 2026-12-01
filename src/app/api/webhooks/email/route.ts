import { after, NextResponse } from "next/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { inboundToken, parseEmailEvent, verifySvixSignature } from "@/lib/email/inbound";
import { runPendingJobs } from "@/lib/jobs/run";

export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 2_000_000;
const fail = (status: number, code: string, message: string) => NextResponse.json({ error: { code, message } }, { status });

/**
 * POST /api/webhooks/email — inbound mail and delivery events from the email provider.
 *
 * Same discipline as the WhatsApp webhook: verify the signature on the RAW body first, store each
 * event in one transaction (deduplicated), answer quickly, process jobs afterwards. Mail is routed
 * to a practice ONLY by the unguessable token in the recipient address; nothing in the body can
 * choose a practice. Unknown recipients and unknown events are acknowledged and discarded.
 * NOT VERIFIED against real Resend (see src/lib/email/inbound.ts).
 */
export async function POST(req: Request) {
  const secret = process.env.EMAIL_WEBHOOK_SECRET;
  if (!secret) {
    console.error("[email] EMAIL_WEBHOOK_SECRET is not set; rejecting webhook");
    return fail(500, "not_configured", "Webhook is not configured");
  }
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY_BYTES) return fail(413, "too_large", "Payload too large");
  const raw = await req.text();
  if (raw.length > MAX_BODY_BYTES) return fail(413, "too_large", "Payload too large");

  const svixId = req.headers.get("svix-id");
  if (!verifySvixSignature(raw, { id: svixId, timestamp: req.headers.get("svix-timestamp"), signature: req.headers.get("svix-signature") }, secret)) {
    return fail(401, "invalid_signature", "Invalid signature");
  }
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return fail(400, "invalid_json", "Body must be JSON"); }

  const event = parseEmailEvent(body, svixId as string);
  if (event.type === "ignored") return NextResponse.json({ data: { received: true, ignored: true } });

  const db = createSupabaseAdminClient();
  try {
    if (event.type === "received") {
      const tokens = event.email.to.map(inboundToken).filter((t): t is string => Boolean(t));
      const { data: accounts, error } = tokens.length
        ? await db.from("email_accounts").select("practice_id").in("inbound_token", tokens).limit(1)
        : { data: [], error: null };
      if (error) throw error;
      const practiceId = accounts?.[0]?.practice_id as string | undefined;
      if (!practiceId) return NextResponse.json({ data: { received: true, routed: false } });   // not for any practice: discard
      const { data, error: rpcError } = await db.rpc("ingest_inbound_email", {
        p_practice_id: practiceId, p_event_id: event.eventId, p_from_email: event.email.fromEmail, p_from_name: event.email.fromName,
        p_subject: event.email.subject, p_message_id: event.email.messageId, p_body: event.email.text, p_sent_at: event.email.sentAt,
        p_payload: { from: event.email.fromEmail, subject: event.email.subject },        // no body copied into the event log
      });
      if (rpcError) {
        if (rpcError.code === "22023") return NextResponse.json({ data: { received: true, rejected: true } });   // malformed: no point retrying
        throw rpcError;
      }
      if (data?.job_id) after(async () => { try { await runPendingJobs({ limit: 10 }); } catch (e) { console.error("[email] background processing failed:", e instanceof Error ? e.message : "unknown error"); } });
      return NextResponse.json({ data: { received: true, duplicate: Boolean(data?.duplicate) } });
    }

    // delivery outcome: find the practice through the message it belongs to
    const { data: msg, error: msgError } = await db.from("messages").select("practice_id").eq("email_message_id", event.emailId).eq("direction", "outbound").maybeSingle();
    if (msgError) throw msgError;
    if (!msg) return NextResponse.json({ data: { received: true, matched: false } });
    const { error: statusError } = await db.rpc("record_email_status", {
      p_practice_id: msg.practice_id, p_email_message_id: event.emailId, p_status: event.status, p_recipient: event.recipient, p_error: event.error, p_payload: { status: event.status },
    });
    if (statusError) throw statusError;
    return NextResponse.json({ data: { received: true, status: event.status } });
  } catch (err) {
    console.error("[email] webhook failed:", err instanceof Error ? err.message : "unknown error");
    return fail(500, "internal_error", "Could not store event");       // the provider retries
  }
}
