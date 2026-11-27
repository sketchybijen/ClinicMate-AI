import { describe, expect, it, vi } from "vitest";
import { createReceptionistStore } from "@/lib/database/ai";
import { createProcessorStore } from "@/lib/database/messaging";

/** A fake Supabase client: serves canned rows per table and records filters and RPC calls. */
function fakeDb(tables: Record<string, unknown>, rpcResults: Record<string, unknown> = {}) {
  const calls: { table: string; filters: Record<string, unknown> }[] = [];
  const rpc = vi.fn(async (name: string, args: unknown) => ({ data: rpcResults[name] ?? null, error: null, args }));
  const db = {
    from(table: string) {
      const rec = { table, filters: {} as Record<string, unknown> };
      calls.push(rec);
      const q: Record<string, unknown> = {};
      for (const m of ["select", "order", "neq", "limit", "overrideTypes"]) q[m] = () => q;
      q.eq = (k: string, v: unknown) => { rec.filters[k] = v; return q; };
      q.single = async () => ({ data: tables[table], error: null });
      q.maybeSingle = async () => ({ data: tables[table], error: null });
      q.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: tables[table], error: null }).then(res);
      return q;
    },
    rpc,
  };
  return { db: db as never, calls, rpc };
}

const base = () => ({
  salons: { name: "Glow", category: "nails", address_line1: "1 High St", address_line2: null, city: "Leeds", postcode: "LS1 4AB", phone: null, email: null, website: null, timezone: "Europe/London", currency: "GBP", opening_hours: {} },
  salon_settings: {
    greeting_message: null, cancellation_policy: "Live cancellation policy", deposit_policy: null, booking_instructions: null, late_arrival_policy: null, refund_policy: null,
    payment_methods: null, appointment_preparation: null, parking_directions: null, draft: null,
  },
  services: [
    { id: "s1", name: "Lash Lift", category: null, description: null, price_cents: 4500, price_is_from: false, duration_minutes: 60, additional_info: null, keywords: null, is_active: true, sort_order: 0, status: "published", draft: null },
    { id: "s2", name: "Brand New Service", category: null, description: null, price_cents: 100, price_is_from: false, duration_minutes: 30, additional_info: null, keywords: null, is_active: true, sort_order: 1, status: "draft", draft: null },
    { id: "s3", name: "Switched Off", category: null, description: null, price_cents: 200, price_is_from: false, duration_minutes: 30, additional_info: null, keywords: null, is_active: false, sort_order: 2, status: "published", draft: null },
  ],
  faqs: [
    { id: "f1", question: "Walk-ins?", answer: "Published answer", keywords: null, is_active: true, sort_order: 0, status: "published", draft: { answer: "Edited, unpublished answer" } },
    { id: "f2", question: "Draft question?", answer: "Never published", keywords: null, is_active: true, sort_order: 1, status: "draft", draft: null },
  ],
  knowledge_entries: [
    { id: "e1", kind: "promotion", title: "Live offer", body: "10% off", keywords: null, expires_on: "2999-01-01", is_active: true, sort_order: 0, status: "published", draft: null },
    { id: "e2", kind: "promotion", title: "Draft offer", body: "50% off", keywords: null, expires_on: null, is_active: true, sort_order: 1, status: "draft", draft: null },
    { id: "e3", kind: "promotion", title: "Expired offer", body: "Half price", keywords: null, expires_on: "2020-01-01", is_active: true, sort_order: 2, status: "published", draft: null },
  ],
});

describe("receptionist knowledge loader (production code)", () => {
  it("gives customers PUBLISHED knowledge only: no drafts, no pending edits, nothing switched off or expired", async () => {
    const { db, rpc } = fakeDb(base(), { search_knowledge: [{ kind: "faq", id: "f1" }] });
    const k = await createReceptionistStore(db).loadKnowledge("salon-1", ["lash"]);
    expect(k.services.map((s) => s.name)).toEqual(["Lash Lift"]);
    expect(k.faqs).toEqual([{ question: "Walk-ins?", answer: "Published answer", keywords: null }]);   // the live answer, not the pending edit
    expect(k.entries?.map((e) => e.title)).toEqual(["Live offer"]);
    expect(rpc).toHaveBeenCalledWith("search_knowledge", { p_salon_id: "salon-1", p_terms: ["lash"], p_limit: 6 });
  });

  it("filters every query by the salon id it was given", async () => {
    const { db, calls } = fakeDb(base(), { search_knowledge: [] });
    await createReceptionistStore(db).loadKnowledge("salon-A", ["x"]);
    for (const c of calls) expect(c.filters.salon_id ?? c.filters.id).toBe("salon-A");
    expect(calls.map((c) => c.table).sort()).toEqual(["faqs", "knowledge_entries", "salon_settings", "salons", "services"]);
  });

  it("preview (owner testing) applies pending edits and includes drafts, still excluding switched-off and expired items", async () => {
    const data = base();
    data.salon_settings.draft = { policies: { cancellation_policy: "Edited cancellation policy" }, business: { name: "Glow Studio", parking_directions: "Mill Lane" } } as never;
    const { db, rpc } = fakeDb(data);
    const k = await createReceptionistStore(db).loadKnowledge("salon-1", ["walk", "ins"], { preview: true });
    expect(k.services.map((s) => s.name).sort()).toEqual(["Brand New Service", "Lash Lift"]);
    expect(k.faqs.find((f) => f.question === "Walk-ins?")?.answer).toBe("Edited, unpublished answer");
    expect(k.faqs.map((f) => f.question)).toContain("Draft question?");
    expect(k.entries?.map((e) => e.title).sort()).toEqual(["Draft offer", "Live offer"]);
    expect(k.salon.name).toBe("Glow Studio");
    expect(k.settings.cancellationPolicy).toBe("Edited cancellation policy");
    expect(k.settings.parkingDirections).toBe("Mill Lane");
    expect(rpc).not.toHaveBeenCalled();     // preview ranks in memory; it does not use the published-only search
  });

  it("uses the LIVE policies and business details for customers even when a draft exists", async () => {
    const data = base();
    data.salon_settings.draft = { policies: { cancellation_policy: "Edited cancellation policy" }, business: { name: "Glow Studio" } } as never;
    const { db } = fakeDb(data, { search_knowledge: [] });
    const k = await createReceptionistStore(db).loadKnowledge("salon-1", []);
    expect(k.settings.cancellationPolicy).toBe("Live cancellation policy");
    expect(k.salon.name).toBe("Glow");
  });

  it("puts the best full-text matches first and tops up with the salon's other FAQs", async () => {
    const data = base();
    data.faqs = [1, 2, 3, 4].map((n) => ({ id: `f${n}`, question: `Q${n}`, answer: `A${n}`, keywords: null, is_active: true, sort_order: n, status: "published", draft: null }));
    const { db } = fakeDb(data, { search_knowledge: [{ kind: "faq", id: "f3" }, { kind: "faq", id: "f4" }] });
    const k = await createReceptionistStore(db).loadKnowledge("salon-1", ["q"]);
    expect(k.faqs.map((f) => f.question)).toEqual(["Q3", "Q4", "Q1", "Q2"]);
  });
});

describe("applying an AI decision", () => {
  it("tells the database whether the handover should pause the AI", async () => {
    const { db, rpc } = fakeDb({}, { apply_ai_decision: { duplicate: false, job_id: "j1" } });
    const store = createProcessorStore(db);
    const input = { salonId: "s", conversationId: "c", inReplyTo: "m", body: "hi" };
    await store.queueAiReply({ ...input, effects: { collectedFields: null, appointment: null, handoff: { reason: "complaint", details: "d", pauseAi: true } } });
    await store.queueAiReply({ ...input, effects: { collectedFields: null, appointment: null, handoff: { reason: "low_confidence", details: "d", pauseAi: false } } });
    await store.queueAiReply({ ...input });
    const pause = rpc.mock.calls.map((c) => (c[1] as Record<string, unknown>).p_pause_ai);
    expect(pause).toEqual([true, false, true]);
  });
});
