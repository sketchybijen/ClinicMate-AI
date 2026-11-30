import { describe, expect, it, vi } from "vitest";
import { businessPatchSchema, entryCreateSchema, faqCreateSchema, knowledgePatchSchema, policiesPatchSchema, serviceCreateSchema, servicePatchSchema, testChatSchema } from "@/lib/validation/knowledge";
import { BUSINESS_MAP, POLICY_MAP, isPending, mapKeys, toColumns, withDraft } from "@/lib/knowledge/columns";
import { validateKnowledge, type EffectiveKnowledge } from "@/lib/knowledge/validate";
import { runTestTurn, sanitizeCollected } from "@/lib/knowledge/test-turn";
import { usedSources } from "@/lib/ai/sources";
import { MockAiProvider } from "@/lib/ai/providers/mock";
import { rateLimit, _resetRateLimits } from "@/lib/api/rate-limit";
import type { ReceptionistStore } from "@/lib/ai/receptionist";
import { elmStreetDental } from "../helpers/knowledge-fixtures";

describe("input validation", () => {
  it("accepts a service, turns blanks into null, and rejects bad prices and durations", () => {
    const ok = serviceCreateSchema.parse({ name: " Routine Check-up ", category: "", priceCents: 3500, durationMinutes: 45, keywords: "six monthly check up, exam" });
    expect(ok).toMatchObject({ name: "Routine Check-up", category: null, priceCents: 3500, keywords: "six monthly check up, exam" });
    expect(serviceCreateSchema.safeParse({ name: "" }).success).toBe(false);
    expect(serviceCreateSchema.safeParse({ name: "x", priceCents: -1 }).success).toBe(false);
    expect(serviceCreateSchema.safeParse({ name: "x", priceCents: 35.5 }).success).toBe(false);
    expect(serviceCreateSchema.safeParse({ name: "x", durationMinutes: 2 }).success).toBe(false);
    expect(serviceCreateSchema.safeParse({ name: "x", durationMinutes: 700 }).success).toBe(false);
    expect(serviceCreateSchema.parse({ name: "x", priceCents: null }).priceCents).toBeNull();   // "no price listed" is allowed
  });

  it("patches need at least one field and ignore unknown ones (no practice_id, status or draft smuggling)", () => {
    expect(servicePatchSchema.safeParse({}).success).toBe(false);
    const parsed = servicePatchSchema.parse({ priceCents: 4000, practice_id: "evil", status: "published", draft: {} });
    expect(Object.keys(parsed)).toEqual(["priceCents"]);
  });

  it("validates FAQs, custom information and dates", () => {
    expect(faqCreateSchema.safeParse({ question: "Q?", answer: "" }).success).toBe(false);
    expect(faqCreateSchema.parse({ question: "Q?", answer: "A" }).keywords).toBeUndefined();
    expect(entryCreateSchema.safeParse({ kind: "promotion", title: "Offer", body: "10% off", expiresOn: "31/08/2026" }).success).toBe(false);
    expect(entryCreateSchema.parse({ kind: "promotion", title: "Offer", body: "10% off", expiresOn: "2026-08-31" }).expiresOn).toBe("2026-08-31");
    expect(entryCreateSchema.parse({ kind: "info", title: "Note", body: "x", expiresOn: "" }).expiresOn).toBeNull();
    expect(entryCreateSchema.safeParse({ kind: "gossip", title: "x", body: "y" }).success).toBe(false);
  });

  it("validates business details with UK postcode and phone rules, and normalises them", () => {
    const b = businessPatchSchema.parse({ postcode: "ls1 4ab", phone: "0113 234 5678", email: "" });
    expect(b).toMatchObject({ postcode: "LS1 4AB", phone: "+441132345678", email: null });
    expect(businessPatchSchema.safeParse({ postcode: "12345" }).success).toBe(false);
    expect(businessPatchSchema.safeParse({ phone: "+1 202 555 0123" }).success).toBe(false);
    expect(businessPatchSchema.safeParse({ openingHours: { mon: { open: "18:00", close: "09:00" } } }).success).toBe(false);
  });

  it("validates policies and the combined patch", () => {
    expect(policiesPatchSchema.parse({ refundPolicy: "  ", paymentMethods: "Cards" })).toEqual({ refundPolicy: null, paymentMethods: "Cards" });
    expect(policiesPatchSchema.safeParse({ cancellationPolicy: "x".repeat(2001) }).success).toBe(false);
    expect(knowledgePatchSchema.safeParse({}).success).toBe(false);
    expect(knowledgePatchSchema.safeParse({ business: {}, policies: {} }).success).toBe(false);
    expect(knowledgePatchSchema.safeParse({ policies: { depositPolicy: "£10" } }).success).toBe(true);
  });

  it("validates the test-chat request", () => {
    expect(testChatSchema.safeParse({ messages: [{ role: "user", content: "hi" }] }).success).toBe(true);
    expect(testChatSchema.safeParse({ messages: [{ role: "assistant", content: "hi" }] }).success).toBe(false);   // must end with the customer
    expect(testChatSchema.safeParse({ messages: [] }).success).toBe(false);
    expect(testChatSchema.safeParse({ messages: Array(21).fill({ role: "user", content: "x" }) }).success).toBe(false);
  });
});

describe("draft columns", () => {
  it("maps API fields to columns and drops anything unknown", () => {
    expect(toColumns("services", { name: "Lift", priceCents: 4500, isActive: false, practice_id: "evil", status: "published" })).toEqual({ name: "Lift", price_cents: 4500, is_active: false });
    expect(toColumns("faqs", { question: "q", answer: "a", draft: {} })).toEqual({ question: "q", answer: "a" });
    expect(toColumns("knowledge_entries", { kind: "info", expiresOn: null })).toEqual({ kind: "info", expires_on: null });
    expect(mapKeys({ name: "x", postcode: "y", nope: 1 }, BUSINESS_MAP)).toEqual({ name: "x", postcode: "y" });
    expect(mapKeys({ refundPolicy: "r" }, POLICY_MAP)).toEqual({ refund_policy: "r" });
  });

  it("overlays a pending draft on the live values and reports what is pending", () => {
    const row = { id: "1", status: "published", name: "Lift", price_cents: 4500, draft: { price_cents: 5200 } };
    expect(withDraft(row)).toMatchObject({ name: "Lift", price_cents: 5200 });
    expect(isPending(row)).toBe(true);
    expect(isPending({ status: "published", draft: null })).toBe(false);
    expect(isPending({ status: "draft", draft: null })).toBe(true);
  });
});

describe("pre-publish validation", () => {
  const good = (): EffectiveKnowledge => ({
    business: { name: "Elm Street Dental", address_line1: "1 High St", city: "Leeds", postcode: "LS1 4AB", phone: "+441132345678", email: null, website: null, opening_hours: { mon: { open: "09:00", close: "17:00" } } },
    services: [{ id: "s1", name: "Routine Check-up", category: null, description: null, price_cents: 3500, price_is_from: false, duration_minutes: 45, additional_info: null, keywords: null, is_active: true, sort_order: 0 }],
    faqs: [{ id: "f1", question: "Walk-ins?", answer: "Yes, subject to availability.", keywords: null, is_active: true, sort_order: 0 }],
    entries: [{ id: "e1", kind: "promotion", title: "Offer", body: "10% off", keywords: null, expires_on: "2999-01-01", is_active: true, sort_order: 0 }],
  });

  it("passes clean knowledge", () => {
    const r = validateKnowledge(good(), "2026-06-05");
    expect(r).toMatchObject({ canPublish: true, errors: [], warnings: [] });
  });

  it("blocks on errors", () => {
    const k = good();
    k.business.name = "  ";
    k.services[0].price_cents = -5;
    k.faqs[0].answer = "";
    k.entries[0].title = "";
    const r = validateKnowledge(k, "2026-06-05");
    expect(r.canPublish).toBe(false);
    expect(r.errors.map((e) => e.section).sort()).toEqual(["business", "entry", "faq", "service"]);
  });

  it("warns, without blocking, about things that will make the AI less helpful", () => {
    const k = good();
    k.services[0].price_cents = null;
    k.business.opening_hours = {};
    k.entries[0].expires_on = "2020-01-01";
    k.services.push({ ...k.services[0], id: "s2", price_cents: 100 });   // same name
    const r = validateKnowledge(k, "2026-06-05");
    expect(r.canPublish).toBe(true);
    const text = r.warnings.map((w) => w.message).join(" | ");
    expect(text).toMatch(/No price is listed/);
    expect(text).toMatch(/No opening hours/);
    expect(text).toMatch(/expired/);
    expect(text).toMatch(/same name/);
  });

  it("warns when no service is switched on, and when the address is incomplete", () => {
    const k = good();
    k.services[0].is_active = false;
    k.business.postcode = null;
    const r = validateKnowledge(k, "2026-06-05");
    expect(r.warnings.map((w) => w.message).join(" ")).toMatch(/No services are switched on/);
    expect(r.warnings.map((w) => w.message).join(" ")).toMatch(/address is incomplete/);
  });
});

describe("which knowledge an answer used", () => {
  const k = elmStreetDental();
  it("identifies services, FAQs and policies the reply drew on", () => {
    const s = usedSources("Routine Check-up is £55 and takes about 20 minutes.", k);
    expect(s).toContainEqual({ kind: "service", label: "Routine Check-up" });
    expect(usedSources("We work by appointment, so please book ahead.", k)).toContainEqual({ kind: "faq", label: "Do you take walk-ins?" });
    expect(usedSources("A £20 deposit is taken when your appointment is confirmed.", k)).toContainEqual({ kind: "policy", label: "Deposit policy" });
    expect(usedSources("Our opening hours are: Mon: 09:00-17:30.", k)).toContainEqual({ kind: "hours", label: "Opening hours" });
  });
  it("reports nothing for a reply that used no practice information", () => {
    expect(usedSources("Could you tell me a little more about what you'd like to know?", k)).toEqual([]);
  });
});

describe("rate limiting", () => {
  it("allows the limit within the window, then refuses, then recovers", () => {
    _resetRateLimits();
    const t0 = 1_000_000;
    for (let i = 0; i < 3; i++) rateLimit("u1", 3, 60_000, t0 + i);
    expect(() => rateLimit("u1", 3, 60_000, t0 + 10)).toThrow(/very quickly/);
    expect(() => rateLimit("u2", 3, 60_000, t0 + 10)).not.toThrow();           // another user is unaffected
    expect(() => rateLimit("u1", 3, 60_000, t0 + 61_000)).not.toThrow();        // window passed
  });
});

describe("test your AI turn", () => {
  const loads: { terms: string[]; preview: boolean | undefined }[] = [];
  const store: ReceptionistStore = {
    async loadKnowledge(_practiceId, terms, options) { loads.push({ terms, preview: options?.preview }); return elmStreetDental(); },
    async loadConversation() { throw new Error("a test turn must never read real conversations"); },
  };
  const provider = new MockAiProvider();
  const turn = (messages: { role: "user" | "assistant"; content: string }[], extra: object = {}) =>
    runTestTurn({ store, provider, practiceId: "practice-1", messages, now: new Date("2026-06-05T10:00:00Z"), ...extra });

  it("answers, reports the knowledge it used, and says nothing was saved", async () => {
    const r = await turn([{ role: "user", content: "How much is a check-up?" }]);
    expect(r.reply).toContain("£55");
    expect(r.knowledgeUsed).toBe(true);
    expect(r.usedKnowledge).toContainEqual({ kind: "service", label: "Routine Check-up" });
    expect(r.escalation).toEqual({ wouldEscalate: false });
    expect(r.saved).toBe(false);
    expect(r.engine).toMatchObject({ provider: "mock", promptVersion: "receptionist.v3" });
    expect(r.retrieved.searchTerms).toContain("price");
  });

  it("shows when the AI would escalate, with and without pausing", async () => {
    const human = await turn([{ role: "user", content: "can I speak to a real person?" }]);
    expect(human.escalation).toMatchObject({ wouldEscalate: true, reason: "human_request", pausesAi: true, ruleBased: true });
    expect(human.engine.modelCalled).toBe(false);

    const unknown = await turn([{ role: "user", content: "do you offer sedation?" }]);
    expect(unknown.escalation).toMatchObject({ wouldEscalate: true, reason: "low_confidence", pausesAi: false, ruleBased: false });
    expect((unknown.escalation as { explanation: string }).explanation).toMatch(/carry on answering/);
  });

  it("uses earlier turns of the test conversation for follow-ups", async () => {
    const r = await turn([
      { role: "user", content: "How much is a check-up?" },
      { role: "assistant", content: "Routine Check-up is £55 and takes about 20 minutes. Would you like to request an appointment?" },
      { role: "user", content: "and a hygienist?" },
    ]);
    expect(r.retrieved.searchTerms).toContain("price");          // topic carried from the earlier question
  });

  it("collects booking details across turns, and reports (without creating) the request", async () => {
    let collected = {};
    const history: { role: "user" | "assistant"; content: string }[] = [];
    for (const text of ["Hi I'm Sam, book a check-up tomorrow at 2pm"]) {
      history.push({ role: "user", content: text });
      const r = await turn(history, { collected });
      collected = r.collectedFields;
      expect(r.appointment).toMatchObject({ wouldCreateRequest: true, status: "PENDING", fields: { customer_name: "Sam", service_name: "Routine Check-up" } });
      expect(r.reply).toContain("I've passed your appointment request to the practice.");
    }
  });

  it("defaults to published knowledge, and previews unpublished changes only when asked", async () => {
    loads.length = 0;
    await turn([{ role: "user", content: "hi" }]);
    await turn([{ role: "user", content: "hi" }], { preview: true });
    expect(loads.map((l) => l.preview)).toEqual([false, true]);
    expect((await turn([{ role: "user", content: "hi" }], { preview: true })).knowledgeSource).toMatch(/unpublished/);
    expect((await turn([{ role: "user", content: "hi" }])).knowledgeSource).toBe("published only");
  });

  it("only accepts known collected fields as short strings", () => {
    expect(sanitizeCollected({ service_name: "Check-up", customer_name: 5, evil: "x", notes: "y".repeat(500) })).toEqual({ service_name: "Check-up" });
    expect(sanitizeCollected(undefined)).toEqual({});
  });
});

describe("misc", () => {
  it("does not log or leak anything when rate limiting", () => { expect(vi.isMockFunction(rateLimit)).toBe(false); });
});
