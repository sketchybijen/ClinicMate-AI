import { after, NextResponse } from "next/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createIngestStore } from "@/lib/database/messaging";
import { ingestWebhookPayload } from "@/lib/whatsapp/ingest";
import { safeEqual, verifyWebhookSignature } from "@/lib/whatsapp/signature";
import { runPendingJobs } from "@/lib/jobs/run";

export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 1_000_000;

/**
 * GET: Meta's one-time webhook verification handshake.
 * Meta sends hub.mode=subscribe, hub.verify_token and hub.challenge; we echo the challenge
 * only if the token matches the one configured in WHATSAPP_VERIFY_TOKEN.
 */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const expected = process.env.WHATSAPP_VERIFY_TOKEN;
  const token = q.get("hub.verify_token");
  const challenge = q.get("hub.challenge");

  if (expected && q.get("hub.mode") === "subscribe" && token && challenge && safeEqual(token, expected)) {
    return new NextResponse(challenge, { status: 200, headers: { "Content-Type": "text/plain" } });
  }
  return new NextResponse("Forbidden", { status: 403 });
}

/**
 * POST: incoming messages and delivery receipts.
 *
 * Order matters: verify the signature on the RAW body first, store everything in one
 * transaction per event (deduplicated), return 200 quickly, and only then process the
 * queued jobs in after(). A storage failure returns 500 so Meta redelivers the event.
 */
export async function POST(req: Request) {
  const appSecret = process.env.WHATSAPP_APP_SECRET;
  if (!appSecret) {
    console.error("[whatsapp] WHATSAPP_APP_SECRET is not set; rejecting webhook");
    return NextResponse.json({ error: { code: "not_configured", message: "Webhook is not configured" } }, { status: 500 });
  }

  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_BODY_BYTES) return NextResponse.json({ error: { code: "too_large", message: "Payload too large" } }, { status: 413 });

  const raw = await req.text();
  if (raw.length > MAX_BODY_BYTES) return NextResponse.json({ error: { code: "too_large", message: "Payload too large" } }, { status: 413 });

  if (!verifyWebhookSignature(raw, req.headers.get("x-hub-signature-256"), appSecret)) {
    return NextResponse.json({ error: { code: "invalid_signature", message: "Invalid signature" } }, { status: 401 });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: { code: "invalid_json", message: "Body must be JSON" } }, { status: 400 });
  }

  try {
    const summary = await ingestWebhookPayload(payload, createIngestStore(createSupabaseAdminClient()));
    if (summary.jobIds.length > 0) {
      // Runs after the response is sent. If this process is cut short, the cron route picks the jobs up.
      after(async () => {
        try { await runPendingJobs({ limit: 10 }); } catch (err) { console.error("[whatsapp] background processing failed:", err instanceof Error ? err.message : "unknown error"); }
      });
    }
    return NextResponse.json({ data: { received: true, messages: summary.messages, statuses: summary.statuses, duplicates: summary.duplicates } });
  } catch (err) {
    console.error("[whatsapp] ingest failed:", err instanceof Error ? err.message : "unknown error");
    return NextResponse.json({ error: { code: "internal_error", message: "Could not store event" } }, { status: 500 });
  }
}
