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
import { buildKnowledge, itemFromDb, serviceFromDb, type CategoryMap } from "@/lib/ai/knowledge-build";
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
      const r = await svc(db, () => db.query<{ practice_id: string; status: string }>("select practice_id, status from whatsapp_accounts where phone_number_id = $1", [phoneNumberId]));
      return r.rows[0] ? { practiceId: r.rows[0].practice_id, status: r.rows[0].status } : null;
    },
    async ingestMessage(practiceId, e, raw) {
      const r = await svc(db, () => db.query<{ r: { duplicate: boolean; job_id?: string } }>(
        "select public.ingest_inbound_message($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb) as r",
        [practiceId, e.messageId, e.waId, e.profileName, e.messageId, e.type, e.body, e.timestamp.toISOString(), JSON.stringify(raw)]));
      return { duplicate: Boolean(r.rows[0].r.duplicate), jobId: r.rows[0].r.job_id ?? null };
    },
    async recordStatus(practiceId, e, raw) {
      const r = await svc(db, () => db.query<{ r: { duplicate: boolean } }>(
        "select public.record_message_status($1,$2,$3,$4,$5::jsonb) as r", [practiceId, e.messageId, e.status, e.errorMessage, JSON.stringify(raw)]));
      return { duplicate: Boolean(r.rows[0].r.duplicate) };
    },
  };

  const processor: ProcessorStore = {
    async getInboundContext(messageId): Promise<InboundContext | null> {
      const m = await svc(db, () => db.query<{ id: string; practice_id: string; conversation_id: string; direction: string; message_type: string; body: string; ai_paused: boolean; opted_out: boolean; ai_enabled: boolean; replied: string }>(
        `select m.id, m.practice_id, m.conversation_id, m.direction, m.message_type, m.body, c.ai_paused, cu.opted_out,
                coalesce(s.ai_enabled, false) as ai_enabled,
                (select count(*) from messages r where r.in_reply_to = m.id and r.sender_type = 'ai')::text as replied
           from messages m join conversations c on c.id = m.conversation_id join patients cu on cu.id = c.patient_id
           left join practice_settings s on s.practice_id = m.practice_id where m.id = $1`, [messageId]));
      const r = m.rows[0];
      if (!r) return null;
      return {
        message: { id: r.id, direction: r.direction, type: r.message_type, body: r.body, practiceId: r.practice_id, conversationId: r.conversation_id },
        conversation: { aiPaused: r.ai_paused }, aiEnabled: r.ai_enabled, optedOut: r.opted_out, alreadyReplied: Number(r.replied) > 0,
      };
    },
    async queueAiReply({ practiceId, conversationId, inReplyTo, body, meta, effects }) {
      const r = await svc(db, () => db.query<{ r: { duplicate: boolean; job_id?: string } }>(
        "select public.apply_ai_decision($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8,$9::jsonb,$10) as r",
        [practiceId, conversationId, inReplyTo, body, JSON.stringify(meta ?? null), effects?.collectedFields ? JSON.stringify(effects.collectedFields) : null,
          effects?.handoff?.reason ?? null, effects?.handoff?.details ?? null, effects?.appointment ? JSON.stringify(effects.appointment) : null,
          effects?.handoff?.pauseAi ?? true]));
      return { duplicate: Boolean(r.rows[0].r.duplicate), jobId: r.rows[0].r.job_id ?? null };
    },
  };

  const delivery: DeliveryStore = {
    async getContext(messageId): Promise<DeliveryContext | null> {
      const r = await svc(db, () => db.query<{ id: string; practice_id: string; conversation_id: string; body: string; status: string; wa_message_id: string | null; wa_id: string; opted_out: boolean; last_inbound_at: string | null; phone_number_id: string | null; token: string | null }>(
        `select m.id, m.practice_id, m.conversation_id, m.body, m.status, m.wa_message_id, cu.wa_id, cu.opted_out, c.last_inbound_at,
                a.phone_number_id, a.access_token_encrypted as token
           from messages m join conversations c on c.id = m.conversation_id join patients cu on cu.id = c.patient_id
           left join whatsapp_accounts a on a.practice_id = m.practice_id and a.status <> 'disconnected'
          where m.id = $1 and m.direction = 'outbound'`, [messageId]));
      const x = r.rows[0];
      if (!x) return null;
      return {
        id: x.id, practiceId: x.practice_id, conversationId: x.conversation_id, body: x.body, status: x.status, waMessageId: x.wa_message_id,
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
    async loadKnowledge(practiceId, terms): Promise<Knowledge> {
      // Mirrors src/lib/database/ai.ts (published mode): the database functions decide what is usable.
      const practice = (await svc(db, () => db.query<{ name: string; timezone: string; currency: string; address_line1: string | null; address_line2: string | null; city: string | null; postcode: string | null; phone: string | null; email: string | null; website: string | null; opening_hours: unknown; location_id: string }>("select p.name, p.timezone, p.currency, l.id as location_id, l.address_line1, l.address_line2, l.city, l.postcode, l.phone, l.email, l.website, l.opening_hours from practices p join locations l on l.practice_id = p.id and l.is_primary where p.id = $1", [practiceId]))).rows[0];
      const cats = (await svc(db, () => db.query<{ key: string; label: string; ai_handling: "answer" | "quote_only" }>("select key, label, ai_handling from knowledge_categories"))).rows;
      const categories: CategoryMap = Object.fromEntries(cats.map((c) => [c.key, { label: c.label, aiHandling: c.ai_handling }]));
      const itemRows = (await svc(db, () => db.query<Record<string, unknown>>("select i.*, i.effective_from::text as effective_from, i.expires_on::text as expires_on, i.clinically_reviewed_on::text as clinically_reviewed_on from public.ai_knowledge_items($1, $2) i", [practiceId, practice.location_id]))).rows;
      const serviceRows = (await svc(db, () => db.query<Record<string, unknown>>("select s.*, s.effective_from::text as effective_from, s.expires_on::text as expires_on from public.ai_services($1, $2) s", [practiceId, practice.location_id]))).rows;
      const hits = (await svc(db, () => db.query<{ kind: string; id: string }>("select kind, id from public.search_knowledge($1, $2, $3::text[], 6)", [practiceId, practice.location_id, terms]))).rows;
      return buildKnowledge({
        practice: { name: practice.name, timezone: practice.timezone, currency: practice.currency },
        location: { addressLine1: practice.address_line1, addressLine2: practice.address_line2, city: practice.city, postcode: practice.postcode, phone: practice.phone, email: practice.email, website: practice.website, openingHours: practice.opening_hours },
        items: itemRows.map((r) => itemFromDb(r, categories)), services: serviceRows.map((r) => serviceFromDb(r)),
        rankedItemIds: hits.filter((h) => h.kind === "item").map((h) => h.id),
      });
    },
    async loadConversation(practiceId, conversationId) {
      const c = await svc(db, () => db.query<{ collected_fields: CollectedFields }>("select collected_fields from conversations where id = $1 and practice_id = $2", [conversationId, practiceId]));
      const m = await svc(db, () => db.query<{ direction: string; body: string }>(
        "select direction, body from messages where conversation_id = $1 and practice_id = $2 and status <> 'failed' order by created_at desc, id limit 12", [conversationId, practiceId]));
      const history: ChatMessage[] = m.rows.reverse().filter((x) => x.body.trim()).map((x) => ({ role: x.direction === "inbound" ? "user" : "assistant", content: x.body }));
      return { collected: c.rows[0]?.collected_fields ?? {}, history };
    },
  };

  return { ingest, processor, delivery, jobs, receptionist };
}

/** A knowledge_items row to seed (inserted by the server, so `status` defaults to published). */
export interface SeedItem {
  category: string; title: string; body: string; slot?: string; keywords?: string; data?: Record<string, unknown>;
  status?: "draft" | "published" | "archived"; aiVisible?: boolean; effectiveFrom?: string; expiresOn?: string;
  /** Clinically reviewed today (quote-only categories are unused until reviewed). */
  reviewed?: boolean;
  /** null/undefined = practice-wide; "shared" = organisation-shared (no practice); a location id = location item. */
  scope?: "shared" | { locationId: string }; overridesItemId?: string; draft?: Record<string, unknown>; sortOrder?: number;
}

export async function insertItem(db: PGlite, organisationId: string, practiceId: string, it: SeedItem, order = 0): Promise<string> {
  const r = await svcQuery(db, `insert into knowledge_items
    (organisation_id, practice_id, location_id, category, slot, title, body, keywords, data, status, draft, ai_visible, effective_from, expires_on,
     clinically_reviewed_on, overrides_item_id, sort_order, version_no, published_at)
    values ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11::jsonb,$12,$13,$14,$15,$16,$17,$18,$19) returning id`,
    [organisationId, it.scope === "shared" ? null : practiceId, it.scope && it.scope !== "shared" ? it.scope.locationId : null, it.category, it.slot ?? null,
      it.title, it.body, it.keywords ?? null, JSON.stringify(it.data ?? {}), it.status ?? "published", it.draft ? JSON.stringify(it.draft) : null,
      it.aiVisible ?? true, it.effectiveFrom ?? null, it.expiresOn ?? null, it.reviewed ? new Date().toISOString().slice(0, 10) : null,
      it.overridesItemId ?? null, it.sortOrder ?? order, (it.status ?? "published") === "published" ? 1 : 0, (it.status ?? "published") === "published" ? new Date().toISOString() : null]);
  return (r.rows[0] as { id: string }).id;
}

/** Adds a practice's knowledge and WhatsApp number to a practice created with createPracticeWithOwner. */
export async function seedPractice(db: PGlite, practiceId: string, opts: {
  name: string; phoneNumberId: string;
  services?: { name: string; price?: number | null; from?: boolean; duration?: number; description?: string; category?: string; keywords?: string; info?: string }[];
  faqs?: { q: string; a: string; keywords?: string }[];
  entries?: { kind?: string; title: string; body: string; keywords?: string; expires?: string }[];
  /** Knowledge Centre v2 items (any category, scope, lifecycle): see SeedItem. */
  items?: SeedItem[];
  settings?: Partial<{ cancellation_policy: string; deposit_policy: string; late_arrival_policy: string; refund_policy: string; payment_methods: string; appointment_preparation: string; parking_directions: string; ai_enabled: boolean }>;
  hours?: unknown; address?: { line1: string; city: string; postcode: string }; connect?: boolean;
}) {
  process.env.WHATSAPP_TOKEN_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
  await db.query("update practices set name = $2, timezone = 'Europe/London' where id = $1", [practiceId, opts.name]);
  // Address and opening hours live on the practice's primary location.
  await db.query("update locations set address_line1 = $2, city = $3, postcode = $4, opening_hours = $5::jsonb where practice_id = $1 and is_primary",
    [practiceId, opts.address?.line1 ?? "12 High Street", opts.address?.city ?? "Leeds", opts.address?.postcode ?? "LS1 4AB",
      JSON.stringify(opts.hours ?? { mon: { open: "09:00", close: "17:30" }, sat: { open: "09:00", close: "16:00" }, sun: { closed: true } })]);
  const s = opts.settings ?? {};
  await db.query("update practice_settings set ai_enabled = $2 where practice_id = $1", [practiceId, s.ai_enabled ?? true]);
  const orgId = (await db.query<{ organisation_id: string }>("select organisation_id from practices where id = $1", [practiceId])).rows[0].organisation_id;
  // Inserted as the server (service role), so these rows are PUBLISHED, exactly like content a practice has published.
  for (const [i, v] of (opts.services ?? []).entries()) {
    await svcQuery(db, "insert into services (practice_id, name, price_cents, price_is_from, duration_minutes, description, category, sort_order, keywords, additional_info, version_no) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,1)",
      [practiceId, v.name, v.price === undefined || v.price === null ? null : Math.round(v.price * 100), v.from ?? false, v.duration ?? null, v.description ?? null, v.category ?? null, i, v.keywords ?? null, v.info ?? null]);
  }
  const SLOT_META: Record<string, { category: string; title: string }> = {
    cancellation_policy: { category: "policies", title: "Cancellation policy" }, deposit_policy: { category: "policies", title: "Deposit policy" },
    late_arrival_policy: { category: "policies", title: "Late arrival policy" }, refund_policy: { category: "policies", title: "Refund policy" },
    payment_methods: { category: "payment_options", title: "Payment methods" }, appointment_preparation: { category: "preparation", title: "Appointment preparation" },
    parking_directions: { category: "opening_hours_locations", title: "Parking and directions" },
  };
  const items: SeedItem[] = [
    ...Object.entries(s).filter(([k, v]) => k in SLOT_META && typeof v === "string").map(([slot, body]) => ({
      ...SLOT_META[slot], slot, body: body as string,
      // appointment preparation is quote-only wording: tests that rely on the assistant quoting it mark it reviewed.
      reviewed: slot === "appointment_preparation",
    })),
    ...(opts.faqs ?? []).map((f) => ({ category: "faqs", title: f.q, body: f.a, keywords: f.keywords })),
    ...(opts.entries ?? []).map((e) => ({
      category: e.kind === "promotion" ? "promotions" : "practice_information", title: e.title, body: e.body, keywords: e.keywords,
      expiresOn: e.expires, data: e.kind && e.kind !== "promotion" ? { legacy_kind: e.kind } : undefined,
    })),
    ...(opts.items ?? []),
  ];
  for (const [n, it] of items.entries()) await insertItem(db, orgId, practiceId, it, n);
  if (opts.connect !== false) {
    await db.query("insert into whatsapp_accounts (practice_id, phone_number_id, access_token_encrypted, status) values ($1,$2,$3,'pending')",
      [practiceId, opts.phoneNumberId, encryptSecret("TEST-TOKEN-0123456789-ABCDEFGH")]);
  }
}

export interface Pipeline {
  /** Simulates one inbound patient message and runs every background job to completion. */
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
