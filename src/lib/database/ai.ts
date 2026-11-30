import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { formatAddress } from "@/lib/ai/knowledge";
import type { ReceptionistStore } from "@/lib/ai/receptionist";
import { rank } from "@/lib/ai/retrieval";
import { primaryLocationQuery } from "@/lib/practice/locations";
import type { ChatMessage, CollectedFields, Knowledge } from "@/lib/ai/types";
import type { OpeningHours } from "@/lib/validation/practice";

/**
 * Loads what the receptionist may know. Runs with the SERVICE ROLE, so every query is filtered by
 * the practice id that came from the verified inbound message (or the signed-in owner), never from
 * anything the customer wrote.
 *
 * Customers are only ever answered from PUBLISHED content. `preview` (used by "Test your AI" for the
 * signed-in owner) additionally overlays unpublished drafts so changes can be tried before publishing.
 */
const must = <T extends { error: { message: string } | null }>(r: T): T => {
  if (r.error) throw new Error(r.error.message);
  return r;
};

const MAX_FAQS = 6;
const MAX_ENTRIES = 10;
const HISTORY_LIMIT = 16;

type Draftable = { status: string; draft: Record<string, unknown> | null };
/** A row's effective values: live columns with any pending draft laid over them. */
export const effective = <T extends Draftable>(row: T): T => ({ ...row, ...(row.draft ?? {}) });

interface ServiceRow extends Draftable { id: string; name: string; category: string | null; description: string | null; price_cents: number | null; price_is_from: boolean; duration_minutes: number | null; additional_info: string | null; keywords: string | null; is_active: boolean; sort_order: number }
interface FaqRow extends Draftable { id: string; question: string; answer: string; keywords: string | null; is_active: boolean; sort_order: number }
interface EntryRow extends Draftable { id: string; kind: string; title: string; body: string; keywords: string | null; expires_on: string | null; is_active: boolean; sort_order: number }

/** Practice name and currency/timezone, plus the primary location's address, contact details and hours. */
interface Biz {
  name: string; timezone: string; currency: string;
  address_line1: string | null; address_line2: string | null; city: string | null; postcode: string | null;
  phone: string | null; email: string | null; website: string | null; opening_hours: unknown;
}

const todayIso = () => new Date().toISOString().slice(0, 10);
const liveEntry = (e: EntryRow) => e.is_active && (!e.expires_on || e.expires_on >= todayIso());

export function createReceptionistStore(db: SupabaseClient): ReceptionistStore {
  return {
    async loadKnowledge(practiceId, terms, options): Promise<Knowledge> {
      const preview = options?.preview === true;
      const [practice, location, settings, services, faqs, entries] = await Promise.all([
        db.from("practices").select("name, timezone, currency").eq("id", practiceId).single(),
        primaryLocationQuery(db, practiceId),
        db.from("practice_settings").select("greeting_message, cancellation_policy, deposit_policy, booking_instructions, late_arrival_policy, refund_policy, payment_methods, appointment_preparation, parking_directions, draft").eq("practice_id", practiceId).single(),
        db.from("services").select("id, name, category, description, price_cents, price_is_from, duration_minutes, additional_info, keywords, is_active, sort_order, status, draft").eq("practice_id", practiceId).order("sort_order").order("name").overrideTypes<ServiceRow[]>(),
        db.from("faqs").select("id, question, answer, keywords, is_active, sort_order, status, draft").eq("practice_id", practiceId).order("sort_order").overrideTypes<FaqRow[]>(),
        db.from("knowledge_entries").select("id, kind, title, body, keywords, expires_on, is_active, sort_order, status, draft").eq("practice_id", practiceId).order("sort_order").overrideTypes<EntryRow[]>(),
      ]);
      for (const r of [practice, location, settings, services, faqs, entries]) must(r);

      // Published rows only, unless previewing (then drafts are included with their pending edits applied).
      const pick = <T extends Draftable>(rows: T[] | null) => (rows ?? []).filter((r) => preview || r.status === "published").map((r) => (preview ? effective(r) : r));
      const svc = pick(services.data).filter((s) => s.is_active);
      const allFaqs = pick(faqs.data).filter((f) => f.is_active);
      const allEntries = pick(entries.data).filter(liveEntry);

      // Which FAQs and info notes to show: best matches first. Published mode uses PostgreSQL full-text
      // search (OR of the customer's words, synonyms and recent context); preview ranks in memory.
      let rankedFaqIds: string[]; let rankedEntryIds: string[];
      if (preview) {
        const q = terms.join(" ");
        rankedFaqIds = rank(allFaqs.map((f) => ({ id: f.id, name: f.question, keywords: f.keywords, extra: f.answer })), q).map((r) => r.item.id);
        rankedEntryIds = rank(allEntries.map((e) => ({ id: e.id, name: e.title, keywords: e.keywords, extra: e.body })), q).map((r) => r.item.id);
      } else {
        const hits = must(await db.rpc("search_knowledge", { p_practice_id: practiceId, p_terms: terms, p_limit: MAX_FAQS })).data as { kind: string; id: string }[] | null;
        rankedFaqIds = (hits ?? []).filter((h) => h.kind === "faq").map((h) => h.id);
        rankedEntryIds = (hits ?? []).filter((h) => h.kind === "entry").map((h) => h.id);
      }

      // Best matches first, then top up with the practice's first FAQs so a loosely worded question still has context.
      const faqOrder = [...rankedFaqIds, ...allFaqs.map((f) => f.id)];
      const faqPicked = [...new Set(faqOrder)].slice(0, MAX_FAQS).map((id) => allFaqs.find((f) => f.id === id)).filter((f): f is FaqRow => Boolean(f));
      // Promotions and special instructions apply broadly, so they are always included; other notes only when relevant.
      const entryPicked = allEntries.filter((e) => e.kind !== "info" || rankedEntryIds.includes(e.id)).slice(0, MAX_ENTRIES);

      const s = { ...practice.data!, ...(location.data as unknown as Omit<Biz, "name" | "timezone" | "currency">) };
      const st = settings.data!;
      const policies = preview && st.draft && typeof st.draft === "object" ? { ...((st.draft as Record<string, Record<string, unknown>>).policies ?? {}) } : {};
      const business = preview && st.draft && typeof st.draft === "object" ? { ...((st.draft as Record<string, Record<string, unknown>>).business ?? {}) } : {};
      const biz = { ...s, ...business } as Biz;
      const pol = { ...st, ...policies, ...(business.parking_directions !== undefined ? { parking_directions: business.parking_directions } : {}) } as typeof st & Record<string, unknown>;

      return {
        practice: {
          name: biz.name,
          address: formatAddress({ addressLine1: biz.address_line1, addressLine2: biz.address_line2, city: biz.city, postcode: biz.postcode }),
          phone: biz.phone, email: biz.email, website: biz.website, timezone: biz.timezone, currency: biz.currency,
          openingHours: (biz.opening_hours ?? {}) as OpeningHours,
        },
        settings: {
          greetingMessage: pol.greeting_message as string | null, cancellationPolicy: pol.cancellation_policy as string | null, depositPolicy: pol.deposit_policy as string | null,
          bookingInstructions: pol.booking_instructions as string | null, lateArrivalPolicy: pol.late_arrival_policy as string | null, refundPolicy: pol.refund_policy as string | null,
          paymentMethods: pol.payment_methods as string | null, appointmentPreparation: pol.appointment_preparation as string | null, parkingDirections: pol.parking_directions as string | null,
        },
        services: svc.map((r) => ({
          id: r.id, name: r.name, category: r.category, description: r.description, priceCents: r.price_cents, priceIsFrom: r.price_is_from,
          durationMinutes: r.duration_minutes, additionalInfo: r.additional_info, keywords: r.keywords,
        })),
        faqs: faqPicked.map((f) => ({ question: f.question, answer: f.answer, keywords: f.keywords })),
        entries: entryPicked.map((e) => ({ title: e.title, body: e.body, kind: e.kind, keywords: e.keywords })),
      };
    },

    async loadConversation(practiceId, conversationId) {
      const [conv, msgs] = await Promise.all([
        db.from("conversations").select("collected_fields").eq("id", conversationId).eq("practice_id", practiceId).single(),
        db.from("messages").select("direction, body, created_at").eq("conversation_id", conversationId).eq("practice_id", practiceId)
          .neq("status", "failed").order("created_at", { ascending: false }).limit(HISTORY_LIMIT),
      ]);
      must(conv); must(msgs);
      const history: ChatMessage[] = (msgs.data ?? []).reverse()
        .filter((m) => m.body && m.body.trim())
        .map((m) => ({ role: m.direction === "inbound" ? "user" : "assistant", content: m.body }));
      return { collected: (conv.data?.collected_fields ?? {}) as CollectedFields, history };
    },
  };
}
