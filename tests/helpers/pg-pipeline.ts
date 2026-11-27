/**
 * Full receive -> understand -> reply -> save -> send pipeline on REAL SQL (PGlite running the
 * production migrations), with the production orchestration code:
 *   webhook payload -> ingestWebhookPayload -> jobs -> processInboundMessage -> receptionist (decide)
 *   -> apply_ai_decision -> send_message job -> deliverOutboundMessage (mock WhatsApp)
 *
 * The only code NOT shared with production is the thin Supabase-client wrappers in
 * src/lib/database/*, which here are re-implemented as direct SQL against the same functions.
 */
import type { PGlite } from "@electric-sql/pglite";
import { randomBytes } from "node:crypto";
import { as } from "./pg";
import { createReceptionist } from "@/lib/ai/receptionist";
import type { ReceptionistStore } from "@/lib/ai/receptionist";
import { formatAddress } from "@/lib/ai/knowledge";
import type { AiProvider, ChatMessage, CollectedFields, Knowledge } from "@/lib/ai/types";
import { processInboundMessage, type InboundContext, type ProcessorStore } from "@/lib/conversation/processor";
import { deliverOutboundMessage, type DeliveryContext, type DeliveryStore } from "@/lib/whatsapp/delivery";
import { ingestWebhookPayload, type IngestStore } from "@/lib/whatsapp/ingest";
import { PermanentJobError, runJobs, type Job, type JobHandler, type JobStore } from "@/lib/jobs/worker";
import { encryptSecret, decryptSecret } from "@/lib/security/crypto";
import { inboundTextPayload } from "./whatsapp-fixtures";

const svc = <T,>(db: PGlite, fn: () => Promise<T>) => as(db, { kind: "service" }, fn);
const svcQuery = (db: PGlite, sql: string, params: unknown[]) => svc(db, () => db.query(sql, params));

export function createPgStores(db: PGlite) {
  const ingest: IngestStore = {
    async findAccount(phoneNumberId) {
      const r = await svc(db, () => db.query<{ salon_id: string; status: string }>("select salon_id, status from whatsapp_accounts where phone_number_id = $1", [phoneNumberId]));
      return r.rows[0] ? { salonId: r.rows[0].salon_id, status: r.rows[0].status } : null;
    },
    async ingestMessage(salonId, e, raw) {
      const r = await svc(db, () => db.query<{ r: { duplicate: boolean; job_id?: string } }>(
        "select public.ingest_inbound_message($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb) as r",
        [salonId, e.messageId, e.waId, e.profileName, e.messageId, e.type, e.body, e.timestamp.toISOString(), JSON.stringify(raw)]));
      return { duplicate: Boolean(r.rows[0].r.duplicate), jobId: r.rows[0].r.job_id ?? null };
    },
    async recordStatus(salonId, e, raw) {
      const r = await svc(db, () => db.query<{ r: { duplicate: boolean } }>(
        "select public.record_message_status($1,$2,$3,$4,$5::jsonb) as r", [salonId, e.messageId, e.status, e.errorMessage, JSON.stringify(raw)]));
      return { duplicate: Boolean(r.rows[0].r.duplicate) };
    },
  };

  const processor: ProcessorStore = {
    async getInboundContext(messageId): Promise<InboundContext | null> {
      const m = await svc(db, () => db.query<{ id: string; salon_id: string; conversation_id: string; direction: string; message_type: string; body: string; ai_paused: boolean; opted_out: boolean; ai_enabled: boolean; replied: string }>(
        `select m.id, m.salon_id, m.conversation_id, m.direction, m.message_type, m.body, c.ai_paused, cu.opted_out,
                coalesce(s.ai_enabled, false) as ai_enabled,
                (select count(*) from messages r where r.in_reply_to = m.id and r.sender_type = 'ai')::text as replied
           from messages m join conversations c on c.id = m.conversation_id join customers cu on cu.id = c.customer_id
           left join salon_settings s on s.salon_id = m.salon_id where m.id = $1`, [messageId]));
      const r = m.rows[0];
      if (!r) return null;
      return {
        message: { id: r.id, direction: r.direction, type: r.message_type, body: r.body, salonId: r.salon_id, conversationId: r.conversation_id },
        conversation: { aiPaused: r.ai_paused }, aiEnabled: r.ai_enabled, optedOut: r.opted_out, alreadyReplied: Number(r.replied) > 0,
      };
    },
    async queueAiReply({ salonId, conversationId, inReplyTo, body, meta, effects }) {
      const r = await svc(db, () => db.query<{ r: { duplicate: boolean; job_id?: string } }>(
        "select public.apply_ai_decision($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8,$9::jsonb,$10) as r",
        [salonId, conversationId, inReplyTo, body, JSON.stringify(meta ?? null), effects?.collectedFields ? JSON.stringify(effects.collectedFields) : null,
          effects?.handoff?.reason ?? null, effects?.handoff?.details ?? null, effects?.appointment ? JSON.stringify(effects.appointment) : null,
          effects?.handoff?.pauseAi ?? true]));
      return { duplicate: Boolean(r.rows[0].r.duplicate), jobId: r.rows[0].r.job_id ?? null };
    },
  };

  const delivery: DeliveryStore = {
    async getContext(messageId): Promise<DeliveryContext | null> {
      const r = await svc(db, () => db.query<{ id: string; salon_id: string; conversation_id: string; body: string; status: string; wa_message_id: string | null; wa_id: string; opted_out: boolean; last_inbound_at: string | null; phone_number_id: string | null; token: string | null }>(
        `select m.id, m.salon_id, m.conversation_id, m.body, m.status, m.wa_message_id, cu.wa_id, cu.opted_out, c.last_inbound_at,
                a.phone_number_id, a.access_token_encrypted as token
           from messages m join conversations c on c.id = m.conversation_id join customers cu on cu.id = c.customer_id
           left join whatsapp_accounts a on a.salon_id = m.salon_id and a.status <> 'disconnected'
          where m.id = $1 and m.direction = 'outbound'`, [messageId]));
      const x = r.rows[0];
      if (!x) return null;
      return {
        id: x.id, salonId: x.salon_id, conversationId: x.conversation_id, body: x.body, status: x.status, waMessageId: x.wa_message_id,
        recipient: x.wa_id, optedOut: x.opted_out, lastInboundAt: x.last_inbound_at ? new Date(x.last_inbound_at).toISOString() : null,
        account: x.phone_number_id && x.token ? { phoneNumberId: x.phone_number_id, tokenEncrypted: x.token } : null,
      };
    },
    async markSent(id, wa) { await svc(db, () => db.query("update messages set wa_message_id = $2, status = 'sent' where id = $1 and status = 'queued'", [id, wa])); },
    async markFailed(id, reason) { await svc(db, () => db.query("update messages set status = 'failed', error = $2 where id = $1 and status in ('queued','sent')", [id, reason])); },
  };

  const jobs: JobStore = {
    async claim(limit, jobId) {
      const r = await svc(db, () => db.query<Job>("select * from public.claim_jobs($1, $2)", [limit, jobId ?? null]));
      return r.rows;
    },
    async complete(id) { await svc(db, () => db.query("update jobs set status = 'completed', locked_at = null where id = $1", [id])); },
    async fail(id, error, { runAt, dead }) {
      await svc(db, () => db.query("update jobs set status = $2, last_error = $3, locked_at = null, run_at = $4 where id = $1", [id, dead ? "dead" : "failed", error, runAt.toISOString()]));
    },
  };

  const receptionist: ReceptionistStore = {
    async loadKnowledge(salonId, terms): Promise<Knowledge> {
      const salon = (await svc(db, () => db.query<{ name: string; category: string; address_line1: string | null; address_line2: string | null; city: string | null; postcode: string | null; phone: string | null; email: string | null; website: string | null; timezone: string; currency: string; opening_hours: Knowledge["salon"]["openingHours"] }>("select * from salons where id = $1", [salonId]))).rows[0];
      const st = (await svc(db, () => db.query<Record<string, string | null>>("select * from salon_settings where salon_id = $1", [salonId]))).rows[0];
      const services = (await svc(db, () => db.query<{ id: string; name: string; category: string | null; description: string | null; price_cents: number | null; price_is_from: boolean; duration_minutes: number | null; additional_info: string | null; keywords: string | null }>("select * from services where salon_id = $1 and is_active and status = 'published' order by sort_order, name", [salonId]))).rows;
      const hits = (await svc(db, () => db.query<{ kind: string; id: string }>("select kind, id from public.search_knowledge($1, $2::text[], 6)", [salonId, terms]))).rows;
      const faqs = (await svc(db, () => db.query<{ id: string; question: string; answer: string; keywords: string | null }>("select id, question, answer, keywords from faqs where salon_id = $1 and is_active and status = 'published' order by sort_order", [salonId]))).rows;
      const entries = (await svc(db, () => db.query<{ id: string; kind: string; title: string; body: string; keywords: string | null }>("select id, kind, title, body, keywords from knowledge_entries where salon_id = $1 and is_active and status = 'published' and (expires_on is null or expires_on >= current_date) order by sort_order limit 10", [salonId]))).rows;
      const faqOrder = [...new Set([...hits.filter((h) => h.kind === "faq").map((h) => h.id), ...faqs.map((f) => f.id)])].slice(0, 6);
      const entryHits = new Set(hits.filter((h) => h.kind === "entry").map((h) => h.id));
      return {
        salon: { name: salon.name, category: salon.category, address: formatAddress({ addressLine1: salon.address_line1, addressLine2: salon.address_line2, city: salon.city, postcode: salon.postcode }), phone: salon.phone, email: salon.email, website: salon.website, timezone: salon.timezone, currency: salon.currency, openingHours: salon.opening_hours },
        settings: {
          greetingMessage: st.greeting_message, cancellationPolicy: st.cancellation_policy, depositPolicy: st.deposit_policy, bookingInstructions: st.booking_instructions,
          lateArrivalPolicy: st.late_arrival_policy, refundPolicy: st.refund_policy, paymentMethods: st.payment_methods, appointmentPreparation: st.appointment_preparation, parkingDirections: st.parking_directions,
        },
        services: services.map((r) => ({ id: r.id, name: r.name, category: r.category, description: r.description, priceCents: r.price_cents, priceIsFrom: r.price_is_from, durationMinutes: r.duration_minutes, additionalInfo: r.additional_info, keywords: r.keywords })),
        faqs: faqOrder.map((id) => faqs.find((f) => f.id === id)!).map((f) => ({ question: f.question, answer: f.answer, keywords: f.keywords })),
        entries: entries.filter((e) => e.kind !== "info" || entryHits.has(e.id)).map((e) => ({ title: e.title, body: e.body, kind: e.kind, keywords: e.keywords })),
      };
    },
    async loadConversation(salonId, conversationId) {
      const c = await svc(db, () => db.query<{ collected_fields: CollectedFields }>("select collected_fields from conversations where id = $1 and salon_id = $2", [conversationId, salonId]));
      const m = await svc(db, () => db.query<{ direction: string; body: string }>(
        "select direction, body from messages where conversation_id = $1 and salon_id = $2 and status <> 'failed' order by created_at desc, id limit 12", [conversationId, salonId]));
      const history: ChatMessage[] = m.rows.reverse().filter((x) => x.body.trim()).map((x) => ({ role: x.direction === "inbound" ? "user" : "assistant", content: x.body }));
      return { collected: c.rows[0]?.collected_fields ?? {}, history };
    },
  };

  return { ingest, processor, delivery, jobs, receptionist };
}

/** Adds a salon's knowledge and WhatsApp number to a salon created with createSalonWithOwner. */
export async function seedSalon(db: PGlite, salonId: string, opts: {
  name: string; phoneNumberId: string;
  services?: { name: string; price?: number | null; from?: boolean; duration?: number; description?: string; category?: string; keywords?: string; info?: string }[];
  faqs?: { q: string; a: string; keywords?: string }[];
  entries?: { kind?: string; title: string; body: string; keywords?: string; expires?: string }[];
  settings?: Partial<{ cancellation_policy: string; deposit_policy: string; late_arrival_policy: string; refund_policy: string; payment_methods: string; appointment_preparation: string; parking_directions: string; ai_enabled: boolean }>;
  hours?: unknown; address?: { line1: string; city: string; postcode: string }; connect?: boolean;
}) {
  process.env.WHATSAPP_TOKEN_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
  await db.query("update salons set name = $2, address_line1 = $3, city = $4, postcode = $5, opening_hours = $6::jsonb, timezone = 'Europe/London' where id = $1",
    [salonId, opts.name, opts.address?.line1 ?? "12 High Street", opts.address?.city ?? "Leeds", opts.address?.postcode ?? "LS1 4AB",
      JSON.stringify(opts.hours ?? { mon: { open: "09:00", close: "17:30" }, sat: { open: "09:00", close: "16:00" }, sun: { closed: true } })]);
  const s = opts.settings ?? {};
  await db.query(`update salon_settings set cancellation_policy = $2, deposit_policy = $3, ai_enabled = $4, late_arrival_policy = $5, refund_policy = $6,
                  payment_methods = $7, appointment_preparation = $8, parking_directions = $9 where salon_id = $1`,
    [salonId, s.cancellation_policy ?? null, s.deposit_policy ?? null, s.ai_enabled ?? true, s.late_arrival_policy ?? null, s.refund_policy ?? null,
      s.payment_methods ?? null, s.appointment_preparation ?? null, s.parking_directions ?? null]);
  // Inserted as the server (service role), so these rows are PUBLISHED, exactly like content a salon has published.
  for (const [i, v] of (opts.services ?? []).entries()) {
    await svcQuery(db, "insert into services (salon_id, name, price_cents, price_is_from, duration_minutes, description, category, sort_order, keywords, additional_info) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
      [salonId, v.name, v.price === undefined || v.price === null ? null : Math.round(v.price * 100), v.from ?? false, v.duration ?? null, v.description ?? null, v.category ?? null, i, v.keywords ?? null, v.info ?? null]);
  }
  for (const f of opts.faqs ?? []) await svcQuery(db, "insert into faqs (salon_id, question, answer, keywords) values ($1,$2,$3,$4)", [salonId, f.q, f.a, f.keywords ?? null]);
  for (const e of opts.entries ?? []) await svcQuery(db, "insert into knowledge_entries (salon_id, kind, title, body, keywords, expires_on) values ($1,$2,$3,$4,$5,$6)", [salonId, e.kind ?? "info", e.title, e.body, e.keywords ?? null, e.expires ?? null]);
  if (opts.connect !== false) {
    await db.query("insert into whatsapp_accounts (salon_id, phone_number_id, access_token_encrypted, status) values ($1,$2,$3,'pending')",
      [salonId, opts.phoneNumberId, encryptSecret("TEST-TOKEN-0123456789-ABCDEFGH")]);
  }
}

export interface Pipeline {
  /** Simulates one inbound customer message and runs every background job to completion. */
  send(opts: { phoneNumberId: string; text: string; from?: string; wamid?: string; name?: string }): Promise<{ summary: Awaited<ReturnType<typeof ingestWebhookPayload>>; jobs: number }>;
  stores: ReturnType<typeof createPgStores>;
  providerCalls: () => number;
}

export function createPipeline(db: PGlite, provider: AiProvider, now = () => new Date("2026-06-05T10:00:00Z")): Pipeline {
  const stores = createPgStores(db);
  let calls = 0;
  const counting: AiProvider = { name: provider.name, model: provider.model, generate: (r) => { calls++; return provider.generate(r); } };
  const generateReply = createReceptionist({ provider: counting, store: stores.receptionist, now });

  const handlers: Record<string, JobHandler> = {
    async process_inbound_message(payload) {
      const r = await processInboundMessage(String(payload.message_id), { store: stores.processor, generateReply });
      if (r.outcome === "missing") throw new PermanentJobError("missing");
      return r;
    },
    async send_message(payload, ctx) {
      return deliverOutboundMessage(String(payload.message_id), { store: stores.delivery, decrypt: decryptSecret }, ctx);
    },
  };

  return {
    stores,
    providerCalls: () => calls,
    async send({ phoneNumberId, text, from, wamid, name }) {
      const payload = inboundTextPayload({ phoneNumberId, body: text, from: from ?? "447700900123", wamid: wamid ?? `wamid.${Math.random().toString(36).slice(2)}`, name: name ?? "Jo" });
      const summary = await ingestWebhookPayload(payload, stores.ingest);
      let ran = 0;
      // Process, then process the jobs those jobs created (e.g. the send job), until the queue is quiet.
      for (let i = 0; i < 6; i++) {
        const r = await runJobs({ store: stores.jobs, handlers, limit: 10 });
        ran += r.ran;
        if (r.ran === 0) break;
      }
      return { summary, jobs: ran };
    },
  };
}
