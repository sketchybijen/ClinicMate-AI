import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createSalonWithOwner, createTestDb } from "../helpers/pg";
import { createPipeline, seedSalon, type Pipeline } from "../helpers/pg-pipeline";
import { MockAiProvider } from "@/lib/ai/providers/mock";
import type { AiProvider, Knowledge } from "@/lib/ai/types";

/**
 * Acceptance tests for the improved receptionist and the Knowledge Centre publish flow.
 * Full conversations on real SQL: ingestion -> jobs -> retrieval -> AI -> validation -> save -> send.
 */
const PN_L = "100000000000011";   // Lash Lounge
const PN_G = "100000000000012";   // Glow Nails (a different salon)
let db: PGlite;
let L: { userId: string; salonId: string };
let G: { userId: string; salonId: string };
let p: Pipeline;
let seq = 0;
const customer = () => `447700900${String(100 + ++seq).padStart(3, "0")}`;

beforeAll(async () => {
  db = await createTestDb();
  L = await createSalonWithOwner(db, "Lash Lounge");
  G = await createSalonWithOwner(db, "Glow Nails");
  await seedSalon(db, L.salonId, {
    name: "Lash Lounge", phoneNumberId: PN_L, address: { line1: "9 Queen Street", city: "Bristol", postcode: "BS1 5AA" },
    hours: { mon: { open: "09:00", close: "18:00" }, tue: { open: "09:00", close: "18:00" }, sat: { open: "10:00", close: "16:00" }, sun: { closed: true } },
    services: [
      { name: "Classic Lash Extensions", price: 60, duration: 120, category: "Lashes", keywords: "eyelash extensions, lash set" },
      { name: "Volume Lash Extensions", price: 75, duration: 150, category: "Lashes" },
      { name: "Lash Infills", price: 35, duration: 60, category: "Lashes", keywords: "refill, fill, top up, maintenance", description: "Keep your set looking full every 2-3 weeks." },
      { name: "Lash Lift", price: 45, duration: 60, category: "Lashes" },
      { name: "Consultation", price: null, duration: 15 },
    ],
    faqs: [{ q: "Do you take walk-ins?", a: "Yes, subject to availability, but booking ahead is best." }, { q: "Do you offer patch tests?", a: "Yes, free of charge 48 hours before your first visit." }],
    settings: {
      cancellation_policy: "Please give 24 hours' notice to cancel or change an appointment.",
      deposit_policy: "A £10 deposit is taken when your appointment is confirmed.",
      late_arrival_policy: "If you are more than 15 minutes late we may need to rebook your appointment.",
      refund_policy: "We do not offer refunds on completed services, but we will always put things right.",
      payment_methods: "We accept all major cards, contactless and cash.",
      appointment_preparation: "Please arrive with clean, makeup-free lashes.",
      parking_directions: "There is a public car park on Mill Lane, two minutes' walk away.",
    },
    entries: [
      { kind: "promotion", title: "Summer offer", body: "10% off Lash Lifts until the end of August.", expires: "2999-01-01" },
      { kind: "promotion", title: "Old offer", body: "Half price infills.", expires: "2020-01-01" },
      { kind: "info", title: "Student discount", body: "Students get 10% off with a valid student card.", keywords: "university college discount" },
    ],
  });
  await seedSalon(db, G.salonId, {
    name: "Glow Nails", phoneNumberId: PN_G, address: { line1: "12 High Street", city: "Leeds", postcode: "LS1 4AB" },
    services: [{ name: "Gel Manicure", price: 35, duration: 45 }],
    faqs: [{ q: "Do you take walk-ins?", a: "No, appointments only." }],
  });
  p = createPipeline(db, new MockAiProvider());
});
afterAll(async () => { await db.close(); });

const lastReply = async (salonId: string, wa: string) =>
  (await db.query<{ body: string; ai_meta: Record<string, unknown> | null }>(
    "select m.body, m.ai_meta from messages m join conversations c on c.id = m.conversation_id join customers cu on cu.id = c.customer_id where cu.salon_id = $1 and cu.wa_id = $2 and m.direction = 'outbound' order by m.created_at desc limit 1", [salonId, wa])).rows[0];
const convo = async (salonId: string, wa: string) =>
  (await db.query<{ ai_paused: boolean }>("select c.ai_paused from conversations c join customers cu on cu.id = c.customer_id where cu.salon_id = $1 and cu.wa_id = $2", [salonId, wa])).rows[0];
const handoffs = async (salonId: string, wa: string) =>
  (await db.query<{ reason: string; status: string }>("select h.reason, h.status from handoffs h join conversations c on c.id = h.conversation_id join customers cu on cu.id = c.customer_id where cu.salon_id = $1 and cu.wa_id = $2", [salonId, wa])).rows;
const ask = async (salonId: string, wa: string, text: string, pn = PN_L) => { await p.send({ phoneNumberId: pn, from: wa, text }); return (await lastReply(salonId, wa))!.body; };
const asOwnerL = <T,>(fn: () => Promise<T>) => as(db, { kind: "user", id: L.userId }, fn);

describe("1-2. Lash extension prices, then a follow-up about infills (conversation memory)", () => {
  const wa = customer();

  it("1. lists every relevant lash extension price, and only those", async () => {
    const r = await ask(L.salonId, wa, "How much are your lash extensions?");
    expect(r).toContain("Classic Lash Extensions £60");
    expect(r).toContain("Volume Lash Extensions £75");
    expect(r).not.toContain("Infills");
    expect(r).not.toContain("Lash Lift");
    expect(await handoffs(L.salonId, wa)).toHaveLength(0);
  });

  it("2. understands 'What about infills?' as a price question about infills", async () => {
    const r = await ask(L.salonId, wa, "What about infills?");
    expect(r).toContain("Lash Infills is £35");
    expect(r).toContain("60 minutes");
    expect(await handoffs(L.salonId, wa)).toHaveLength(0);
  });

  it("resolves 'Do you offer that?' and 'How much are those?' from context", async () => {
    expect(await ask(L.salonId, wa, "Do you offer that?")).toContain("Yes, we offer Lash Infills");
    expect(await ask(L.salonId, wa, "How much are those?")).toContain("Lash Infills is £35");
  });

  it("understands different wording for the same service (refills, top up)", async () => {
    const other = customer();
    expect(await ask(L.salonId, other, "do you do eyelash refills?")).toContain("Yes, we offer Lash Infills");
    expect(await ask(L.salonId, other, "how much to top up my lashes")).toContain("£35");
  });

  it("never asks again for details already given, and handles an ambiguous service by asking which", async () => {
    const w = customer();
    expect(await ask(L.salonId, w, "Hi I'm Dana, I'd like to book lash extensions tomorrow at 2pm")).toMatch(/Did you mean Classic Lash Extensions and Volume Lash Extensions\?/);
    const reqs = await db.query("select 1 from appointment_requests where whatsapp_number = $1", [w]);
    expect(reqs.rows).toHaveLength(0);
    const r = await ask(L.salonId, w, "the classic one");
    // Service, date, time and name were all supplied: the request is complete and nothing is re-asked.
    expect(r).toContain("I've passed your appointment request to the salon.");
    const saved = await db.query<{ customer_name: string; service_name: string; status: string }>("select customer_name, service_name, status from appointment_requests where whatsapp_number = $1", [w]);
    expect(saved.rows).toEqual([{ customer_name: "Dana", service_name: "Classic Lash Extensions", status: "PENDING" }]);
  });

  it("a second request in the same conversation does not ask for the name again", async () => {
    const w = customer();
    await ask(L.salonId, w, "Hi I'm Eli, book a lash lift tomorrow at 10am");
    const r = await ask(L.salonId, w, "can I also book a lash lift next friday at 3pm");
    expect(r).not.toMatch(/name/i);
    expect(r).toContain("I've passed your appointment request to the salon.");
    const n = await db.query<{ n: string }>("select count(*)::text as n from appointment_requests where whatsapp_number = $1", [w]);
    expect(n.rows[0].n).toBe("2");
  });
});

describe("3-5. Opening hours, walk-ins, and different wording from the FAQ", () => {
  it("3. answers opening hours", async () => {
    expect(await ask(L.salonId, customer(), "What time do you open?")).toBe("Our opening hours are: Mon: 09:00-18:00, Tue: 09:00-18:00, Sat: 10:00-16:00, Sun: closed.");
  });

  it("4. answers whether walk-ins are accepted", async () => {
    expect(await ask(L.salonId, customer(), "Do you take walk-ins?")).toBe("Yes, subject to availability, but booking ahead is best.");
  });

  it.each([
    "Can I just turn up without booking?",
    "do I need an appointment or can I drop in",
    "is it ok to come in without an appointment",
  ])("5. answers the walk-in question worded differently: %j", async (text) => {
    const wa = customer();
    expect(await ask(L.salonId, wa, text)).toBe("Yes, subject to availability, but booking ahead is best.");
    expect(await handoffs(L.salonId, wa)).toHaveLength(0);
  });

  it("uses the owner's policies, parking, payment and preparation fields", async () => {
    const wa = customer();
    expect(await ask(L.salonId, wa, "is there anywhere to park?")).toBe("There is a public car park on Mill Lane, two minutes' walk away.");
    expect(await ask(L.salonId, wa, "can I pay by card?")).toBe("We accept all major cards, contactless and cash.");
    expect(await ask(L.salonId, wa, "what if I'm running late")).toContain("more than 15 minutes late");
    expect(await ask(L.salonId, wa, "how should I prepare for my appointment?")).toBe("Please arrive with clean, makeup-free lashes.");
    expect(await ask(L.salonId, wa, "do you have any offers?")).toContain("10% off Lash Lifts");
    expect(await handoffs(L.salonId, wa)).toHaveLength(0);
  });

  it("finds custom information through the owner's keywords, and ignores expired promotions", async () => {
    const wa = customer();
    expect(await ask(L.salonId, wa, "is there a discount for university students?")).toBe("Students get 10% off with a valid student card.");
    expect(await ask(L.salonId, wa, "any promotions?")).not.toContain("Half price");
  });

  it("answers a refund POLICY question, but hands over a refund REQUEST", async () => {
    const a = customer();
    expect(await ask(L.salonId, a, "what is your refund policy?")).toContain("We do not offer refunds on completed services");
    expect(await handoffs(L.salonId, a)).toHaveLength(0);
    const b = customer();
    await ask(L.salonId, b, "I want a refund");
    expect((await handoffs(L.salonId, b))[0]).toMatchObject({ reason: "refund", status: "open" });
    expect((await convo(L.salonId, b)).ai_paused).toBe(true);
  });
});

describe("6. A question the salon has not answered", () => {
  it("is answered honestly, with next steps, and asks the team to follow up WITHOUT pausing the AI", async () => {
    const wa = customer();
    const r = await ask(L.salonId, wa, "Do you do microblading?");
    expect(r).toMatch(/don't have that information/);
    expect(r).toMatch(/prices, opening hours or an appointment request/);
    expect(r).not.toMatch(/yes, we (do|offer)/i);          // never pretends
    expect(r).not.toMatch(/[£$€]\s?\d/);                   // never invents a price
    expect((await handoffs(L.salonId, wa))[0]).toMatchObject({ reason: "low_confidence", status: "open" });
    expect((await convo(L.salonId, wa)).ai_paused).toBe(false);
    expect(await ask(L.salonId, wa, "ok how much is a lash lift")).toContain("£45");   // still answers
  });

  it("asks a clarifying question, not a handover, when the message is too vague", async () => {
    const wa = customer();
    const r = await ask(L.salonId, wa, "hmm");
    expect(r).toMatch(/tell me a little more/);
    expect(await handoffs(L.salonId, wa)).toHaveLength(0);
  });

  it("does not invent a price for a service that has none listed", async () => {
    const wa = customer();
    const r = await ask(L.salonId, wa, "how much is a consultation?");
    expect(r).not.toMatch(/[£$€]\s?\d/);
  });
});

describe("7-8. Handover: asking for a human, and complaints", () => {
  it("7. a request for a human hands over and pauses the AI", async () => {
    const wa = customer();
    await ask(L.salonId, wa, "Can I speak to a real person please?");
    expect((await handoffs(L.salonId, wa))[0]).toMatchObject({ reason: "human_request", status: "open" });
    expect((await convo(L.salonId, wa)).ai_paused).toBe(true);
    expect((await lastReply(L.salonId, wa)).ai_meta).toMatchObject({ model_called: false });
  });

  it("8. a complaint hands over and pauses the AI; nothing further is sent automatically", async () => {
    const wa = customer();
    await ask(L.salonId, wa, "I'm really unhappy with my lash set, I want to make a complaint");
    expect((await handoffs(L.salonId, wa))[0]).toMatchObject({ reason: "complaint", status: "open" });
    const before = (await db.query<{ n: string }>("select count(*)::text as n from messages m join conversations c on c.id = m.conversation_id join customers cu on cu.id = c.customer_id where cu.wa_id = $1 and m.direction = 'outbound'", [wa])).rows[0].n;
    await p.send({ phoneNumberId: PN_L, from: wa, text: "how much is a lash lift?" });
    const after = (await db.query<{ n: string }>("select count(*)::text as n from messages m join conversations c on c.id = m.conversation_id join customers cu on cu.id = c.customer_id where cu.wa_id = $1 and m.direction = 'outbound'", [wa])).rows[0].n;
    expect(after).toBe(before);
  });
});

describe("9-10. The salon changes a price and publishes it", () => {
  it("the AI keeps using the PUBLISHED price until the change is published, then uses the new one in a new conversation", async () => {
    const lift = (await db.query<{ id: string }>("select id from services where salon_id = $1 and name = 'Lash Lift'", [L.salonId])).rows[0].id;
    const before = customer();
    expect(await ask(L.salonId, before, "how much is a lash lift?")).toContain("£45");

    // The owner edits the price. This is a DRAFT: customers still see £45.
    await asOwnerL(() => db.query("update services set draft = $2::jsonb where id = $1", [lift, JSON.stringify({ price_cents: 5200 })]));
    const duringDraft = customer();
    expect(await ask(L.salonId, duringDraft, "how much is a lash lift?")).toContain("£45");

    // The owner publishes. New conversations get £52.
    const result = await asOwnerL(() => db.query<{ r: { services: number } }>("select public.publish_knowledge($1) as r", [L.salonId]));
    expect(result.rows[0].r.services).toBe(1);
    const after = customer();
    const r = await ask(L.salonId, after, "how much is a lash lift?");
    expect(r).toContain("£52");
    expect(r).not.toContain("£45");
  });

  it("a brand-new unpublished service or FAQ is invisible until published", async () => {
    await asOwnerL(() => db.query("insert into services (salon_id, name, price_cents, keywords) values ($1, 'Brow Lamination', 4000, 'brow lift')", [L.salonId]));
    await asOwnerL(() => db.query("insert into faqs (salon_id, question, answer) values ($1, 'Do you offer gift vouchers?', 'Yes, from any value.')", [L.salonId]));
    const wa = customer();
    expect(await ask(L.salonId, wa, "how much is brow lamination?")).not.toContain("£40");
    expect(await ask(L.salonId, wa, "do you offer gift vouchers?")).not.toContain("Yes, from any value");
    await asOwnerL(() => db.query("select public.publish_knowledge($1)", [L.salonId]));
    const wb = customer();
    expect(await ask(L.salonId, wb, "how much is brow lamination?")).toContain("£40");
    expect(await ask(L.salonId, wb, "do you offer gift vouchers?")).toBe("Yes, from any value.");
  });
});

describe("11. One salon cannot reach another salon's information", () => {
  it("each salon's receptionist answers only from its own knowledge", async () => {
    const a = customer(); const b = customer();
    expect(await ask(L.salonId, a, "do you take walk-ins?", PN_L)).toContain("subject to availability");
    expect(await ask(G.salonId, b, "do you take walk-ins?", PN_G)).toBe("No, appointments only.");
    const lashAtGlow = await ask(G.salonId, b, "how much are lash extensions?", PN_G);
    expect(lashAtGlow).not.toMatch(/£60|£75|Lash/);
    expect(await ask(G.salonId, b, "where are you?", PN_G)).toContain("Leeds");
  });

  it("only the requesting salon's knowledge is sent to the model", async () => {
    const seen: Knowledge[] = [];
    const spy: AiProvider = { name: "mock", model: "spy", generate: async (r) => { seen.push(r.knowledge); return new MockAiProvider().generate(r); } };
    await createPipeline(db, spy).send({ phoneNumberId: PN_G, from: customer(), text: "how much is a manicure and are there any offers?" });
    const sent = JSON.stringify(seen[0]);
    expect(sent).not.toMatch(/Lash|Queen Street|Bristol|Summer offer|Mill Lane/);
    expect(seen[0].salon.name).toBe("Glow Nails");
  });

  it("salon owners cannot read or change another salon's knowledge, drafts or publish state", async () => {
    const asG = <T,>(fn: () => Promise<T>) => as(db, { kind: "user", id: G.userId }, fn);
    expect((await asG(() => db.query("select 1 from services where salon_id = $1", [L.salonId]))).rows).toHaveLength(0);
    expect((await asG(() => db.query("select 1 from knowledge_entries where salon_id = $1", [L.salonId]))).rows).toHaveLength(0);
    expect((await asG(() => db.query("select 1 from salon_settings where salon_id = $1", [L.salonId]))).rows).toHaveLength(0);
    await expect(asG(() => db.query("select public.publish_knowledge($1)", [L.salonId]))).rejects.toThrow(/only the owner or an admin/);
    const sneaky = await asG(() => db.query("update services set draft = '{\"price_cents\": 1}'::jsonb where salon_id = $1", [L.salonId]));
    expect(sneaky.affectedRows).toBe(0);
  });
});
