import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createPracticeWithOwner, createTestDb } from "../helpers/pg";
import { createPipeline, seedPractice, type Pipeline } from "../helpers/pg-pipeline";
import { MockAiProvider } from "@/lib/ai/providers/mock";
import type { AiProvider, Knowledge } from "@/lib/ai/types";

/**
 * Acceptance tests for the receptionist and the Knowledge Centre publish flow.
 * Full conversations on real SQL: ingestion -> jobs -> retrieval -> AI -> validation -> save -> send.
 * All practices, people and prices here are synthetic.
 */
const PN_L = "100000000000011";   // Elm Street Dental
const PN_G = "100000000000012";   // Riverside Dental Care (a different practice)
let db: PGlite;
let L: { userId: string; practiceId: string };
let G: { userId: string; practiceId: string };
let p: Pipeline;
let seq = 0;
const customer = () => `447700900${String(100 + ++seq).padStart(3, "0")}`;

beforeAll(async () => {
  db = await createTestDb();
  L = await createPracticeWithOwner(db, "Elm Street Dental");
  G = await createPracticeWithOwner(db, "Riverside Dental Care");
  await seedPractice(db, L.practiceId, {
    name: "Elm Street Dental", phoneNumberId: PN_L, address: { line1: "9 Queen Street", city: "Bristol", postcode: "BS1 5AA" },
    hours: { mon: { open: "09:00", close: "18:00" }, tue: { open: "09:00", close: "18:00" }, sat: { open: "10:00", close: "16:00" }, sun: { closed: true } },
    services: [
      { name: "Routine Check-up", price: 55, duration: 20, category: "Examinations", keywords: "six monthly check up, dental exam" },
      { name: "New Patient Examination", price: 85, duration: 45, category: "Examinations", keywords: "first visit, registration" },
      { name: "Hygienist Appointment", price: 75, duration: 30, category: "Hygiene", keywords: "scale and polish, teeth cleaning, clean", description: "A regular hygiene visit with a dental hygienist." },
      { name: "Teeth Whitening Consultation", price: 35, duration: 30, category: "Cosmetic" },
      { name: "Clear Aligner Consultation", price: null, duration: 30, category: "Orthodontics" },
    ],
    faqs: [{ q: "Do you take walk-ins?", a: "We work by appointment, so please book ahead." }, { q: "Do you offer gift vouchers?", a: "Yes, from any value." }],
    settings: {
      cancellation_policy: "Please give 24 hours' notice to cancel or change an appointment.",
      deposit_policy: "A £20 deposit is taken when your appointment is confirmed.",
      late_arrival_policy: "If you are more than 15 minutes late we may need to rebook your appointment.",
      refund_policy: "We do not offer refunds on completed treatment, but we will always put things right.",
      payment_methods: "We accept all major cards, contactless and cash.",
      appointment_preparation: "Please arrive 10 minutes early and bring photo ID.",
      parking_directions: "There is a public car park on Mill Lane, two minutes' walk away.",
    },
    entries: [
      { kind: "promotion", title: "Summer offer", body: "10% off Hygienist Appointments until the end of August.", expires: "2999-01-01" },
      { kind: "promotion", title: "Old offer", body: "Half price whitening consultations.", expires: "2020-01-01" },
      { kind: "info", title: "Student discount", body: "Students get 10% off with a valid student card.", keywords: "university college discount" },
    ],
  });
  await seedPractice(db, G.practiceId, {
    name: "Riverside Dental Care", phoneNumberId: PN_G, address: { line1: "12 High Street", city: "Leeds", postcode: "LS1 4AB" },
    services: [{ name: "Routine Check-up", price: 40, duration: 20 }],
    faqs: [{ q: "Do you take walk-ins?", a: "No, appointments only." }],
  });
  p = createPipeline(db, new MockAiProvider());
});
afterAll(async () => { await db.close(); });

const lastReply = async (practiceId: string, wa: string) =>
  (await db.query<{ body: string; ai_meta: Record<string, unknown> | null }>(
    "select m.body, m.ai_meta from messages m join conversations c on c.id = m.conversation_id join patients cu on cu.id = c.patient_id where cu.practice_id = $1 and cu.wa_id = $2 and m.direction = 'outbound' order by m.created_at desc limit 1", [practiceId, wa])).rows[0];
const convo = async (practiceId: string, wa: string) =>
  (await db.query<{ ai_paused: boolean }>("select c.ai_paused from conversations c join patients cu on cu.id = c.patient_id where cu.practice_id = $1 and cu.wa_id = $2", [practiceId, wa])).rows[0];
const handoffs = async (practiceId: string, wa: string) =>
  (await db.query<{ reason: string; status: string }>("select h.reason, h.status from handoffs h join conversations c on c.id = h.conversation_id join patients cu on cu.id = c.patient_id where cu.practice_id = $1 and cu.wa_id = $2", [practiceId, wa])).rows;
const ask = async (practiceId: string, wa: string, text: string, pn = PN_L) => { await p.send({ phoneNumberId: pn, from: wa, text }); return (await lastReply(practiceId, wa))!.body; };
const asOwnerL = <T,>(fn: () => Promise<T>) => as(db, { kind: "user", id: L.userId }, fn);

describe("1-2. Check-up prices, then a follow-up about the hygienist (conversation memory)", () => {
  const wa = customer();

  it("1. lists every relevant check-up price, and only those", async () => {
    const r = await ask(L.practiceId, wa, "How much are your check-ups?");
    expect(r).toContain("Routine Check-up £55");
    expect(r).toContain("New Patient Examination £85");
    expect(r).not.toContain("Hygienist");
    expect(r).not.toContain("Whitening");
    expect(await handoffs(L.practiceId, wa)).toHaveLength(0);
  });

  it("2. understands 'What about the hygienist?' as a price question about the hygienist", async () => {
    const r = await ask(L.practiceId, wa, "What about the hygienist?");
    expect(r).toContain("Hygienist Appointment is £75");
    expect(r).toContain("30 minutes");
    expect(await handoffs(L.practiceId, wa)).toHaveLength(0);
  });

  it("resolves 'Do you offer that?' and 'How much are those?' from context", async () => {
    expect(await ask(L.practiceId, wa, "Do you offer that?")).toContain("Yes, we offer Hygienist Appointment");
    expect(await ask(L.practiceId, wa, "How much are those?")).toContain("Hygienist Appointment is £75");
  });

  it("understands different wording for the same service (scale and polish, teeth clean)", async () => {
    const other = customer();
    expect(await ask(L.practiceId, other, "do you do a scale and polish?")).toContain("Yes, we offer Hygienist Appointment");
    expect(await ask(L.practiceId, other, "how much for a teeth clean")).toContain("£75");
  });

  it("never asks again for details already given, and handles an ambiguous service by asking which", async () => {
    const w = customer();
    expect(await ask(L.practiceId, w, "Hi I'm Dana, I'd like to book a check-up tomorrow at 2pm")).toMatch(/Did you mean Routine Check-up and New Patient Examination\?/);
    const reqs = await db.query("select 1 from appointment_requests where whatsapp_number = $1", [w]);
    expect(reqs.rows).toHaveLength(0);
    const r = await ask(L.practiceId, w, "the routine one");
    // Service, date, time and name were all supplied: the request is complete and nothing is re-asked.
    expect(r).toContain("I've passed your appointment request to the practice.");
    const saved = await db.query<{ customer_name: string; service_name: string; status: string }>("select customer_name, service_name, status from appointment_requests where whatsapp_number = $1", [w]);
    expect(saved.rows).toEqual([{ customer_name: "Dana", service_name: "Routine Check-up", status: "PENDING" }]);
  });

  it("a second request in the same conversation does not ask for the name again", async () => {
    const w = customer();
    await ask(L.practiceId, w, "Hi I'm Eli, book a hygienist appointment tomorrow at 10am");
    const r = await ask(L.practiceId, w, "can I also book a hygienist appointment next friday at 3pm");
    expect(r).not.toMatch(/name/i);
    expect(r).toContain("I've passed your appointment request to the practice.");
    const n = await db.query<{ n: string }>("select count(*)::text as n from appointment_requests where whatsapp_number = $1", [w]);
    expect(n.rows[0].n).toBe("2");
  });
});

describe("3-5. Opening hours, walk-ins, and different wording from the FAQ", () => {
  it("3. answers opening hours", async () => {
    expect(await ask(L.practiceId, customer(), "What time do you open?")).toBe("Our opening hours are: Mon: 09:00-18:00, Tue: 09:00-18:00, Sat: 10:00-16:00, Sun: closed.");
  });

  it("4. answers whether walk-ins are accepted", async () => {
    expect(await ask(L.practiceId, customer(), "Do you take walk-ins?")).toBe("We work by appointment, so please book ahead.");
  });

  it.each([
    "Can I just turn up without booking?",
    "do I need an appointment or can I drop in",
    "is it ok to come in without an appointment",
  ])("5. answers the walk-in question worded differently: %j", async (text) => {
    const wa = customer();
    expect(await ask(L.practiceId, wa, text)).toBe("We work by appointment, so please book ahead.");
    expect(await handoffs(L.practiceId, wa)).toHaveLength(0);
  });

  it("uses the practice's policies, parking, payment and preparation fields", async () => {
    const wa = customer();
    expect(await ask(L.practiceId, wa, "is there anywhere to park?")).toBe("There is a public car park on Mill Lane, two minutes' walk away.");
    expect(await ask(L.practiceId, wa, "can I pay by card?")).toBe("We accept all major cards, contactless and cash.");
    expect(await ask(L.practiceId, wa, "what if I'm running late")).toContain("more than 15 minutes late");
    expect(await ask(L.practiceId, wa, "how should I prepare for my appointment?")).toBe("Please arrive 10 minutes early and bring photo ID.");
    expect(await ask(L.practiceId, wa, "do you have any offers?")).toContain("10% off Hygienist Appointments");
    expect(await handoffs(L.practiceId, wa)).toHaveLength(0);
  });

  it("finds custom information through the practice's keywords, and ignores expired promotions", async () => {
    const wa = customer();
    expect(await ask(L.practiceId, wa, "is there a discount for university students?")).toBe("Students get 10% off with a valid student card.");
    expect(await ask(L.practiceId, wa, "any promotions?")).not.toContain("Half price");
  });

  it("answers a refund POLICY question, but hands over a refund REQUEST", async () => {
    const a = customer();
    expect(await ask(L.practiceId, a, "what is your refund policy?")).toContain("We do not offer refunds on completed treatment");
    expect(await handoffs(L.practiceId, a)).toHaveLength(0);
    const b = customer();
    await ask(L.practiceId, b, "I want a refund");
    expect((await handoffs(L.practiceId, b))[0]).toMatchObject({ reason: "refund", status: "open" });
    expect((await convo(L.practiceId, b)).ai_paused).toBe(true);
  });

  it("answers an administrative question about emergency appointments without escalating", async () => {
    const wa = customer();
    const r = await ask(L.practiceId, wa, "do you offer emergency appointments?");
    expect(r).not.toMatch(/999|NHS 111/);
    expect(await handoffs(L.practiceId, wa)).not.toContainEqual(expect.objectContaining({ reason: "urgent_clinical" }));
  });
});

describe("6. A question the practice has not answered", () => {
  it("is answered honestly, with next steps, and asks the team to follow up WITHOUT pausing the AI", async () => {
    const wa = customer();
    const r = await ask(L.practiceId, wa, "Do you offer sedation?");
    expect(r).toMatch(/don't have that information/);
    expect(r).toMatch(/prices, opening hours or an appointment request/);
    expect(r).not.toMatch(/yes, we (do|offer)/i);          // never pretends
    expect(r).not.toMatch(/[£$€]\s?\d/);                   // never invents a price
    expect((await handoffs(L.practiceId, wa))[0]).toMatchObject({ reason: "low_confidence", status: "open" });
    expect((await convo(L.practiceId, wa)).ai_paused).toBe(false);
    expect(await ask(L.practiceId, wa, "ok how much is a hygienist appointment?")).toContain("£75");   // still answers
  });

  it("asks a clarifying question, not a handover, when the message is too vague", async () => {
    const wa = customer();
    const r = await ask(L.practiceId, wa, "hmm");
    expect(r).toMatch(/tell me a little more/);
    expect(await handoffs(L.practiceId, wa)).toHaveLength(0);
  });

  it("does not invent a price for a service that has none listed", async () => {
    const wa = customer();
    const r = await ask(L.practiceId, wa, "how much is an aligner consultation?");
    expect(r).not.toMatch(/[£$€]\s?\d/);
  });
});

describe("7-8. Handover: asking for a human, and complaints", () => {
  it("7. a request for a human hands over and pauses the AI", async () => {
    const wa = customer();
    await ask(L.practiceId, wa, "Can I speak to a real person please?");
    expect((await handoffs(L.practiceId, wa))[0]).toMatchObject({ reason: "human_request", status: "open" });
    expect((await convo(L.practiceId, wa)).ai_paused).toBe(true);
    expect((await lastReply(L.practiceId, wa)).ai_meta).toMatchObject({ model_called: false });
  });

  it("8. a complaint hands over and pauses the AI; nothing further is sent automatically", async () => {
    const wa = customer();
    await ask(L.practiceId, wa, "I'm really unhappy with my last visit, I want to make a complaint");
    expect((await handoffs(L.practiceId, wa))[0]).toMatchObject({ reason: "complaint", status: "open" });
    const before = (await db.query<{ n: string }>("select count(*)::text as n from messages m join conversations c on c.id = m.conversation_id join patients cu on cu.id = c.patient_id where cu.wa_id = $1 and m.direction = 'outbound'", [wa])).rows[0].n;
    await p.send({ phoneNumberId: PN_L, from: wa, text: "how much is a hygienist appointment?" });
    const after = (await db.query<{ n: string }>("select count(*)::text as n from messages m join conversations c on c.id = m.conversation_id join patients cu on cu.id = c.patient_id where cu.wa_id = $1 and m.direction = 'outbound'", [wa])).rows[0].n;
    expect(after).toBe(before);
  });

  it("8b. a clinical concern is never answered by the AI: fixed wording, no model call, AI paused", async () => {
    const wa = customer();
    const r = await ask(L.practiceId, wa, "I have a toothache, what should I take?");
    expect((await handoffs(L.practiceId, wa))[0]).toMatchObject({ reason: "clinical_concern", status: "open" });
    expect((await convo(L.practiceId, wa)).ai_paused).toBe(true);
    expect(r).toMatch(/can't give clinical advice/);
    expect(r).not.toMatch(/ibuprofen|paracetamol|painkiller/i);
    expect((await lastReply(L.practiceId, wa)).ai_meta).toMatchObject({ model_called: false });
  });

  it("8c. an urgent concern gets the emergency signposting wording and alerts the team", async () => {
    const wa = customer();
    const r = await ask(L.practiceId, wa, "my face is swollen and I can't swallow");
    expect((await handoffs(L.practiceId, wa))[0]).toMatchObject({ reason: "urgent_clinical", status: "open" });
    expect((await convo(L.practiceId, wa)).ai_paused).toBe(true);
    expect(r).toMatch(/999/);
    expect(r).toMatch(/NHS 111/);
    expect((await lastReply(L.practiceId, wa)).ai_meta).toMatchObject({ model_called: false, rule: "urgent_clinical" });
  });
});

describe("9-10. The practice changes a price and publishes it", () => {
  it("the AI keeps using the PUBLISHED price until the change is published, then uses the new one in a new conversation", async () => {
    const hyg = (await db.query<{ id: string }>("select id from services where practice_id = $1 and name = 'Hygienist Appointment'", [L.practiceId])).rows[0].id;
    const before = customer();
    expect(await ask(L.practiceId, before, "how much is a hygienist appointment?")).toContain("£75");

    // The practice edits the price. This is a DRAFT: patients still see £75.
    await asOwnerL(() => db.query("update services set draft = $2::jsonb where id = $1", [hyg, JSON.stringify({ price_cents: 8200 })]));
    const duringDraft = customer();
    expect(await ask(L.practiceId, duringDraft, "how much is a hygienist appointment?")).toContain("£75");

    // The practice publishes. New conversations get £82.
    const result = await asOwnerL(() => db.query<{ r: { services: number } }>("select public.publish_knowledge($1) as r", [L.practiceId]));
    expect(result.rows[0].r.services).toBe(1);
    const after = customer();
    const r = await ask(L.practiceId, after, "how much is a hygienist appointment?");
    expect(r).toContain("£82");
    expect(r).not.toContain("£75");
  });

  it("a brand-new unpublished service or FAQ is invisible until published", async () => {
    await asOwnerL(() => db.query("insert into services (practice_id, name, price_cents, keywords) values ($1, 'Dental Implant Consultation', 4000, 'implants')", [L.practiceId]));
    await asOwnerL(() => db.query("insert into knowledge_items (practice_id, category, title, body) values ($1, 'faqs', 'Do you offer interest free finance?', 'Yes, on larger treatment plans.')", [L.practiceId]));
    const wa = customer();
    expect(await ask(L.practiceId, wa, "how much is an implant consultation?")).not.toContain("£40");
    expect(await ask(L.practiceId, wa, "do you offer interest free finance?")).not.toContain("Yes, on larger treatment plans");
    await asOwnerL(() => db.query("select public.publish_knowledge($1)", [L.practiceId]));
    const wb = customer();
    expect(await ask(L.practiceId, wb, "how much is an implant consultation?")).toContain("£40");
    expect(await ask(L.practiceId, wb, "do you offer interest free finance?")).toBe("Yes, on larger treatment plans.");
  });
});

describe("11. One practice cannot reach another practice's information", () => {
  it("each practice's receptionist answers only from its own knowledge", async () => {
    const a = customer(); const b = customer();
    expect(await ask(L.practiceId, a, "do you take walk-ins?", PN_L)).toContain("by appointment");
    expect(await ask(G.practiceId, b, "do you take walk-ins?", PN_G)).toBe("No, appointments only.");
    const hygienistAtRiverside = await ask(G.practiceId, b, "how much are hygienist appointments?", PN_G);
    expect(hygienistAtRiverside).not.toMatch(/£75|£85|£55|Hygienist/);
    expect(await ask(G.practiceId, b, "where are you?", PN_G)).toContain("Leeds");
  });

  it("only the requesting practice's knowledge is sent to the model", async () => {
    const seen: Knowledge[] = [];
    const spy: AiProvider = { name: "mock", model: "spy", generate: async (r) => { seen.push(r.knowledge); return new MockAiProvider().generate(r); } };
    await createPipeline(db, spy).send({ phoneNumberId: PN_G, from: customer(), text: "how much is a check-up and are there any offers?" });
    const sent = JSON.stringify(seen[0]);
    expect(sent).not.toMatch(/Hygienist|Queen Street|Bristol|Summer offer|Mill Lane/);
    expect(seen[0].practice.name).toBe("Riverside Dental Care");
  });

  it("practice owners cannot read or change another practice's knowledge, drafts or publish state", async () => {
    const asG = <T,>(fn: () => Promise<T>) => as(db, { kind: "user", id: G.userId }, fn);
    expect((await asG(() => db.query("select 1 from services where practice_id = $1", [L.practiceId]))).rows).toHaveLength(0);
    expect((await asG(() => db.query("select 1 from knowledge_items where practice_id = $1", [L.practiceId]))).rows).toHaveLength(0);
    expect((await asG(() => db.query("select 1 from practice_settings where practice_id = $1", [L.practiceId]))).rows).toHaveLength(0);
    await expect(asG(() => db.query("select public.publish_knowledge($1)", [L.practiceId]))).rejects.toThrow(/permission to publish/);
    const sneaky = await asG(() => db.query("update services set draft = '{\"price_cents\": 1}'::jsonb where practice_id = $1", [L.practiceId]));
    expect(sneaky.affectedRows).toBe(0);
  });
});
