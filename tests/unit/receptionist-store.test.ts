import { describe, expect, it, vi } from "vitest";
import { createReceptionistStore } from "@/lib/database/ai";
import { createProcessorStore } from "@/lib/database/messaging";

/** A fake Supabase client: serves canned rows per table, canned results per RPC, and records filters and RPC calls. */
function fakeDb(tables: Record<string, unknown>, rpcResults: Record<string, unknown> = {}) {
  const calls: { table: string; filters: Record<string, unknown> }[] = [];
  const rpc = vi.fn(async (name: string, args: unknown) => ({ data: rpcResults[name] ?? null, error: null, args }));
  const db = {
    from(table: string) {
      const rec = { table, filters: {} as Record<string, unknown> };
      calls.push(rec);
      const q: Record<string, unknown> = {};
      for (const m of ["select", "order", "neq", "limit", "overrideTypes", "or", "in"]) q[m] = () => q;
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

const CATEGORIES = [
  { key: "faqs", label: "FAQs", ai_handling: "answer" },
  { key: "promotions", label: "Promotions", ai_handling: "answer" },
  { key: "policies", label: "Policies", ai_handling: "answer" },
  { key: "aftercare", label: "Aftercare", ai_handling: "quote_only" },
  { key: "practice_information", label: "Practice information", ai_handling: "answer" },
];

const item = (over: Record<string, unknown>) => ({
  id: "i?", practice_id: "practice-1", location_id: null, category: "faqs", slot: null, overrides_item_id: null, title: "T", body: "B", keywords: null,
  data: {}, status: "published", draft: null, effective_from: null, expires_on: null, ai_visible: true, sort_order: 0, clinically_reviewed_on: null, ...over,
});
const service = (over: Record<string, unknown>) => ({
  id: "s?", practice_id: "practice-1", location_id: null, overrides_service_id: null, name: "S", category: null, description: null, price_cents: 100, price_is_from: false,
  duration_minutes: 30, additional_info: null, keywords: null, is_active: true, ai_visible: true, effective_from: null, expires_on: null, sort_order: 0, status: "published", draft: null, ...over,
});

const base = () => ({
  practices: { name: "Elm Street Dental", timezone: "Europe/London", currency: "GBP", organisation_id: "org-1" },
  // Address, contact details and opening hours come from the practice's primary location.
  locations: { id: "loc-1", address_line1: "1 High St", address_line2: null, city: "Leeds", postcode: "LS1 4AB", phone: null, email: null, website: null, opening_hours: {}, draft: null },
  practice_settings: { draft: null },
  knowledge_categories: CATEGORIES,
});

const TODAY = new Date().toISOString().slice(0, 10);

describe("receptionist knowledge loader (production code), published mode", () => {
  it("asks the database for what the assistant may use at the primary location, and builds knowledge from exactly that", async () => {
    const items = [
      item({ id: "f1", title: "Walk-ins?", body: "Published answer" }),
      item({ id: "p1", category: "promotions", title: "Live offer", body: "10% off" }),
      item({ id: "c1", category: "policies", slot: "cancellation_policy", title: "Cancellation policy", body: "Live cancellation policy" }),
    ];
    const { db, rpc } = fakeDb(base(), {
      ai_knowledge_items: items, ai_services: [service({ id: "s1", name: "Routine Check-up", price_cents: 5500, duration_minutes: 60 })],
      search_knowledge: [{ kind: "item", id: "f1" }],
    });
    const k = await createReceptionistStore(db).loadKnowledge("practice-1", ["checkup"]);
    expect(k.services.map((s) => s.name)).toEqual(["Routine Check-up"]);
    expect(k.faqs).toEqual([{ question: "Walk-ins?", answer: "Published answer", keywords: null }]);
    expect(k.entries?.map((e) => e.title)).toEqual(["Live offer"]);
    expect(k.settings.cancellationPolicy).toBe("Live cancellation policy");
    expect(k.practice.address).toBe("1 High St, Leeds, LS1 4AB");
    expect(rpc).toHaveBeenCalledWith("ai_knowledge_items", { p_practice_id: "practice-1", p_location_id: "loc-1" });
    expect(rpc).toHaveBeenCalledWith("ai_services", { p_practice_id: "practice-1", p_location_id: "loc-1" });
    expect(rpc).toHaveBeenCalledWith("search_knowledge", { p_practice_id: "practice-1", p_location_id: "loc-1", p_terms: ["checkup"], p_limit: 6 });
    expect(k.notUsed).toBeUndefined();
  });

  it("filters every query by the practice id it was given", async () => {
    const { db, calls } = fakeDb(base(), { ai_knowledge_items: [], ai_services: [], search_knowledge: [] });
    await createReceptionistStore(db).loadKnowledge("practice-A", ["x"]);
    for (const c of calls.filter((c) => c.table !== "knowledge_categories")) expect(c.filters.practice_id ?? c.filters.id).toBe("practice-A");
    expect(calls.map((c) => c.table).sort()).toEqual(["knowledge_categories", "locations", "practices"]);
  });

  it("marks quote-only categories as verbatim-only and labels them", async () => {
    const { db } = fakeDb(base(), {
      ai_knowledge_items: [item({ id: "a1", category: "aftercare", title: "Your aftercare sheet", body: "Follow the sheet.", clinically_reviewed_on: TODAY })],
      ai_services: [], search_knowledge: [{ kind: "item", id: "a1" }],
    });
    const k = await createReceptionistStore(db).loadKnowledge("practice-1", ["aftercare"]);
    expect(k.entries).toEqual([expect.objectContaining({ title: "Your aftercare sheet", category: "aftercare", categoryLabel: "Aftercare", verbatimOnly: true })]);
  });

  it("only includes non-promotion notes when they match the question; promotions are always included", async () => {
    const { db } = fakeDb(base(), {
      ai_knowledge_items: [item({ id: "n1", category: "practice_information", title: "About us", body: "x" }), item({ id: "n2", category: "practice_information", title: "Parking note", body: "y" }), item({ id: "p1", category: "promotions", title: "Offer", body: "z" })],
      ai_services: [], search_knowledge: [{ kind: "item", id: "n2" }],
    });
    const k = await createReceptionistStore(db).loadKnowledge("practice-1", ["parking"]);
    expect(k.entries?.map((e) => e.title).sort()).toEqual(["Offer", "Parking note"]);
  });

  it("puts the best full-text matches first and tops up with the practice's other FAQs", async () => {
    const faqs = [1, 2, 3, 4].map((n) => item({ id: `f${n}`, title: `Q${n}`, body: `A${n}`, sort_order: n }));
    const { db } = fakeDb(base(), { ai_knowledge_items: faqs, ai_services: [], search_knowledge: [{ kind: "item", id: "f3" }, { kind: "item", id: "f4" }] });
    const k = await createReceptionistStore(db).loadKnowledge("practice-1", ["q"]);
    expect(k.faqs.map((f) => f.question)).toEqual(["Q3", "Q4", "Q1", "Q2"]);
  });

  it("a database failure is an error, never an empty (and therefore invented-around) knowledge base", async () => {
    const db = { from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ single: async () => ({ data: null, error: { message: "boom" } }) }), single: async () => ({ data: null, error: { message: "boom" } }) }) }) }), rpc: async () => ({ data: null, error: { message: "boom" } }) } as never;
    await expect(createReceptionistStore(db).loadKnowledge("practice-1", [])).rejects.toThrow("boom");
  });
});

describe("receptionist knowledge loader, preview mode (Test your AI)", () => {
  const preview = (rows: { items?: unknown[]; services?: unknown[]; settings?: unknown; location?: unknown }) => {
    const data = { ...base(), knowledge_items: rows.items ?? [], services: rows.services ?? [] } as Record<string, unknown>;
    if (rows.settings) data.practice_settings = rows.settings;
    if (rows.location) data.locations = rows.location;
    const f = fakeDb(data);
    return { ...f, load: (terms: string[] = ["x"]) => createReceptionistStore(f.db).loadKnowledge("practice-1", terms, { preview: true }) };
  };

  it("applies pending edits and includes drafts, and does not use the published-only RPCs", async () => {
    const { load, rpc } = preview({
      items: [
        item({ id: "f1", title: "Walk-ins?", body: "Published answer", draft: { body: "Edited, unpublished answer" } }),
        item({ id: "f2", title: "Draft question?", body: "Never published", status: "draft" }),
        item({ id: "c1", category: "policies", slot: "cancellation_policy", title: "Cancellation policy", body: "Live", draft: { body: "Edited cancellation policy" } }),
      ],
      services: [service({ id: "s1", name: "Routine Check-up" }), service({ id: "s2", name: "Brand New Service", status: "draft" }), service({ id: "s3", name: "Switched Off", is_active: false })],
      settings: { draft: { name: "Elm Street Dental Care" } },
      location: { ...base().locations, draft: { phone: "+441132000000" } },
    });
    const k = await load(["walk", "ins"]);
    expect(k.services.map((s) => s.name).sort()).toEqual(["Brand New Service", "Routine Check-up"]);
    expect(k.faqs.find((f) => f.question === "Walk-ins?")?.answer).toBe("Edited, unpublished answer");
    expect(k.faqs.map((f) => f.question)).toContain("Draft question?");
    expect(k.settings.cancellationPolicy).toBe("Edited cancellation policy");
    expect(k.practice.name).toBe("Elm Street Dental Care");
    expect(k.practice.phone).toBe("+441132000000");
    expect(rpc).not.toHaveBeenCalled();
    expect(k.notUsed).toEqual(expect.arrayContaining([{ title: "Switched Off", category: "Services and prices", reason: "Marked as not currently offered" }]));
  });

  it("still excludes staff-only, expired, not-yet-effective and unreviewed clinical wording, and says why", async () => {
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const { load } = preview({
      items: [
        item({ id: "a", title: "Staff only", body: "x", ai_visible: false }),
        item({ id: "b", title: "Expired", body: "x", expires_on: "2020-01-01" }),
        item({ id: "c", title: "Later", body: "x", effective_from: tomorrow }),
        item({ id: "d", category: "aftercare", title: "Aftercare draft", body: "x", status: "draft" }),
        item({ id: "e", category: "aftercare", title: "Reviewed aftercare", body: "x", clinically_reviewed_on: TODAY }),
        item({ id: "f", category: "aftercare", title: "Reviewed then edited", body: "x", clinically_reviewed_on: TODAY, draft: { body: "edited wording" } }),
        item({ id: "g", title: "Visible", body: "x" }),
      ],
    });
    const k = await load(["aftercare"]);
    expect(k.faqs.map((f) => f.question)).toEqual(["Visible"]);
    expect(k.entries?.map((e) => e.title)).toEqual(["Reviewed aftercare"]);
    const why = Object.fromEntries((k.notUsed ?? []).map((n) => [n.title, n.reason]));
    expect(why).toMatchObject({
      "Staff only": "Hidden from the assistant (staff only)", Expired: "Expired", Later: "Not in effect yet",
      "Aftercare draft": "Waiting for a clinician to review the wording", "Reviewed then edited": "Waiting for a clinician to review the wording",
    });
  });

  it("a location item replaces a practice item with the same slot, and a shared item applies to the practice", async () => {
    const { load } = preview({
      items: [
        item({ id: "p", category: "policies", slot: "cancellation_policy", title: "Cancellation policy", body: "Practice-wide policy" }),
        item({ id: "l", category: "policies", slot: "cancellation_policy", location_id: "loc-1", title: "Cancellation policy", body: "Location policy" }),
        item({ id: "s", practice_id: null, category: "policies", slot: "refund_policy", title: "Refund policy", body: "Group refund policy" }),
      ],
    });
    const k = await load();
    expect(k.settings.cancellationPolicy).toBe("Location policy");
    expect(k.settings.refundPolicy).toBe("Group refund policy");
    expect(k.notUsed?.find((n) => n.title === "Cancellation policy")?.reason).toBe("Replaced by a more specific item");
  });
});

describe("applying an AI decision", () => {
  it("tells the database whether the handover should pause the AI", async () => {
    const { db, rpc } = fakeDb({}, { apply_ai_decision: { duplicate: false, job_id: "j1" } });
    const store = createProcessorStore(db);
    const input = { practiceId: "s", conversationId: "c", inReplyTo: "m", body: "hi" };
    await store.queueAiReply({ ...input, effects: { collectedFields: null, appointment: null, handoff: { reason: "complaint", details: "d", pauseAi: true } } });
    await store.queueAiReply({ ...input, effects: { collectedFields: null, appointment: null, handoff: { reason: "low_confidence", details: "d", pauseAi: false } } });
    await store.queueAiReply({ ...input });
    const pause = rpc.mock.calls.map((c) => (c[1] as Record<string, unknown>).p_pause_ai);
    expect(pause).toEqual([true, false, true]);
  });
});
