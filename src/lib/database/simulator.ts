import "server-only";
import { randomInt } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ApiError } from "@/lib/api/errors";
import { encryptSecret } from "@/lib/security/crypto";
import { isMockMessageId } from "@/lib/whatsapp/client";
import { isSimulatedNumber } from "@/lib/whatsapp/simulate";
import { SAMPLE_ENTRIES, SAMPLE_FAQS, SAMPLE_HOURS, SAMPLE_SERVICES, SAMPLE_SETTINGS } from "@/lib/ai/sample-data";

/** Runs with the service role; every query is scoped to the caller's practice and to simulated numbers only. */
export async function ensureSimulatorAccount(db: SupabaseClient, practiceId: string): Promise<string> {
  const { data, error } = await db.from("whatsapp_accounts").select("phone_number_id").eq("practice_id", practiceId).maybeSingle();
  if (error) throw error;
  if (data) return data.phone_number_id;

  if (!process.env.WHATSAPP_TOKEN_ENCRYPTION_KEY) {
    throw new ApiError(400, "not_configured", "Set WHATSAPP_TOKEN_ENCRYPTION_KEY in .env.local first (see .env.example).");
  }
  // A throwaway, obviously fake number id; never a real Meta id, never marked connected.
  const phoneNumberId = `9${String(randomInt(0, 1e12)).padStart(12, "0")}`;
  const { error: insertError } = await db.from("whatsapp_accounts").insert({
    practice_id: practiceId, phone_number_id: phoneNumberId, status: "pending",
    access_token_encrypted: encryptSecret("SIMULATOR-NOT-A-REAL-CREDENTIAL"),
    last_error: "Created by the local simulator. This is not a real WhatsApp connection.",
  });
  if (insertError) throw insertError;
  return phoneNumberId;
}

export async function loadSimulatorState(db: SupabaseClient, practiceId: string, wa: string) {
  if (!isSimulatedNumber(wa)) throw new ApiError(400, "bad_request", "The simulator only uses the test numbers 447700900000 to 447700900999.");

  const { data: customer, error: ce } = await db.from("patients").select("id, name").eq("practice_id", practiceId).eq("wa_id", wa).maybeSingle();
  if (ce) throw ce;
  const empty = { messages: [], conversation: null, handoffs: [], appointmentRequests: [] };
  if (!customer) return empty;

  const { data: conv, error: ve } = await db.from("conversations").select("id, ai_paused, ai_paused_reason, collected_fields").eq("practice_id", practiceId).eq("patient_id", customer.id).maybeSingle();
  if (ve) throw ve;
  if (!conv) return empty;

  const [msgs, handoffs, requests] = await Promise.all([
    db.from("messages").select("id, direction, sender_type, body, status, error, wa_message_id, ai_meta, created_at").eq("conversation_id", conv.id).eq("practice_id", practiceId).order("created_at").order("direction", { ascending: false }).limit(200),
    db.from("handoffs").select("id, reason, status, details, created_at").eq("conversation_id", conv.id).eq("practice_id", practiceId).order("created_at", { ascending: false }),
    db.from("appointment_requests").select("id, customer_name, whatsapp_number, service_name, preferred_date, preferred_time, notes, status, created_at").eq("patient_id", customer.id).eq("practice_id", practiceId).order("created_at", { ascending: false }),
  ]);
  for (const r of [msgs, handoffs, requests]) if (r.error) throw r.error;

  return {
    messages: (msgs.data ?? []).map((m) => ({ ...m, simulated: isMockMessageId(m.wa_message_id) })),
    conversation: { id: conv.id, aiPaused: conv.ai_paused, aiPausedReason: conv.ai_paused_reason, collectedFields: conv.collected_fields },
    handoffs: handoffs.data ?? [],
    appointmentRequests: requests.data ?? [],
  };
}

export async function knowledgeCounts(db: SupabaseClient, practiceId: string) {
  const [services, faqs] = await Promise.all([
    db.from("services").select("id", { count: "exact", head: true }).eq("practice_id", practiceId).eq("is_active", true),
    db.from("faqs").select("id", { count: "exact", head: true }).eq("practice_id", practiceId).eq("is_active", true),
  ]);
  if (services.error) throw services.error;
  if (faqs.error) throw faqs.error;
  return { services: services.count ?? 0, faqs: faqs.count ?? 0 };
}

/**
 * Loads sample services, FAQs, policies and opening hours, but ONLY into a practice that has no services
 * and no FAQs yet, so it can never overwrite a practice's real information. Policies and hours are filled
 * only where empty.
 */
export async function seedSampleKnowledge(db: SupabaseClient, practiceId: string): Promise<{ seeded: boolean }> {
  const counts = await knowledgeCounts(db, practiceId);
  if (counts.services > 0 || counts.faqs > 0) return { seeded: false };

  const s = await db.from("services").insert(SAMPLE_SERVICES.map((v) => ({ ...v, practice_id: practiceId })));
  if (s.error) throw s.error;
  const f = await db.from("faqs").insert(SAMPLE_FAQS.map((v) => ({ ...v, practice_id: practiceId })));
  if (f.error) throw f.error;

  const e = await db.from("knowledge_entries").insert(SAMPLE_ENTRIES.map((v) => ({ ...v, practice_id: practiceId })));
  if (e.error) throw e.error;

  const policyColumns = Object.keys(SAMPLE_SETTINGS) as (keyof typeof SAMPLE_SETTINGS)[];
  const { data: settings, error: se } = await db.from("practice_settings").select(policyColumns.join(", ")).eq("practice_id", practiceId).maybeSingle();
  if (se) throw se;
  const existing = (settings ?? {}) as unknown as Record<string, string | null>;
  const patch: Record<string, string> = {};
  for (const col of policyColumns) if (!existing[col]) patch[col] = SAMPLE_SETTINGS[col];
  if (Object.keys(patch).length) {
    const u = await db.from("practice_settings").update(patch).eq("practice_id", practiceId);
    if (u.error) throw u.error;
  }

  // Opening hours belong to the primary location.
  const { data: location, error: ve } = await db.from("locations").select("opening_hours").eq("practice_id", practiceId).eq("is_primary", true).maybeSingle();
  if (ve) throw ve;
  if (!location?.opening_hours || Object.keys(location.opening_hours).length === 0) {
    const u = await db.from("locations").update({ opening_hours: SAMPLE_HOURS }).eq("practice_id", practiceId).eq("is_primary", true);
    if (u.error) throw u.error;
  }
  return { seeded: true };
}

export interface JobProblem { type: string; status: string; error: string | null; hint: string | null }

/** Background jobs that failed since `since`, with a plain-English hint for the most common cause. */
export async function recentJobProblems(db: SupabaseClient, practiceId: string, since: Date): Promise<JobProblem[]> {
  const { data, error } = await db.from("jobs").select("type, status, last_error")
    .eq("practice_id", practiceId).in("status", ["failed", "dead"]).gte("updated_at", since.toISOString()).limit(5);
  if (error) throw error;
  return (data ?? []).map((j) => ({
    type: j.type, status: j.status, error: j.last_error,
    hint: /apply_ai_decision|Could not find the function|schema cache/i.test(j.last_error ?? "")
      ? "A database migration is missing. Run migrations 7 and 8 (20261127000007_ai_decisions.sql, 20261127000008_message_arrival_time.sql) in the Supabase SQL Editor."
      : null,
  }));
}

/** Deletes one simulated customer (and, by cascade, its conversation, messages, handovers and requests). */
export async function resetSimulatedCustomer(db: SupabaseClient, practiceId: string, wa: string) {
  if (!isSimulatedNumber(wa)) throw new ApiError(400, "bad_request", "Only simulated test numbers can be reset.");
  const { error } = await db.from("patients").delete().eq("practice_id", practiceId).eq("wa_id", wa);
  if (error) throw error;
}
