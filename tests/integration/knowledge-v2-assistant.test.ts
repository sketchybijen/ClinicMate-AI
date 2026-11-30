import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { randomBytes } from "node:crypto";
import { as, createPracticeWithOwner, createTestDb, type TestPractice } from "../helpers/pg";
import { createPipeline, insertItem, seedPractice, type Pipeline, type SeedItem } from "../helpers/pg-pipeline";
import { MockAiProvider } from "@/lib/ai/providers/mock";
import { itemFromDb, resolvePreview, serviceFromDb, type CategoryMap } from "@/lib/ai/knowledge-build";
import { resolveForAssistant } from "@/lib/knowledge/resolve";
import type { Knowledge } from "@/lib/ai/types";

/**
 * What the assistant may know under Knowledge Centre v2, judged by the REAL database functions
 * (ai_knowledge_items / ai_services / search_knowledge) and the same assembly code as production.
 * All data is synthetic.
 */
let db: PGlite;
let A: TestPractice;          // organisation 1, practice A
let A2: { practiceId: string; locationId: string };   // organisation 1, another practice
let B: TestPractice;          // organisation 2
let secondLocation: string;   // another site of practice A
let p: Pipeline;
let seq = 0;
const PN_A = "100000000000101"; const PN_B = "100000000000102";
const customer = () => `4477009${String(500 + ++seq).padStart(5, "0")}`.slice(0, 12);

const TODAY = new Date().toISOString().slice(0, 10);
const days = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  process.env.WHATSAPP_TOKEN_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
  db = await createTestDb();
  A = await createPracticeWithOwner(db, "Elm Street Dental");
  B = await createPracticeWithOwner(db, "Riverside Dental Care");
  A2 = await as(db, { kind: "user", id: A.userId }, async () => {
    const r = await db.query<{ r: { practice_id: string; location_id: string } }>("select public.create_practice($1, 'Elm Street Orthodontics', '2 Mill Lane', null, 'Leeds', 'LS1 4AB') as r", [A.organisationId]);
    return { practiceId: r.rows[0].r.practice_id, locationId: r.rows[0].r.location_id };
  });
  secondLocation = (await db.query<{ id: string }>("insert into locations (practice_id, name, address_line1) values ($1, 'Elm Street North', '9 North Rd') returning id", [A.practiceId])).rows[0].id;
  await seedPractice(db, A.practiceId, { name: "Elm Street Dental", phoneNumberId: PN_A, services: [{ name: "Routine Check-up", price: 55 }] });
  await seedPractice(db, B.practiceId, { name: "Riverside Dental Care", phoneNumberId: PN_B, services: [{ name: "Routine Check-up", price: 60 }] });
  await db.query("update practices set name = 'Elm Street Orthodontics' where id = $1", [A2.practiceId]);
  p = createPipeline(db, new MockAiProvider());
});
afterAll(async () => { await db.close(); });

const know = (practiceId: string, terms: string[] = ["x"]): Promise<Knowledge> => p.stores.receptionist.loadKnowledge(practiceId, terms);
const seed = (it: SeedItem, practice = A) => insertItem(db, practice.organisationId, practice.practiceId, it);
const lastReply = async (wa: string) =>
  (await db.query<{ body: string }>("select m.body from messages m join conversations c on c.id = m.conversation_id join patients cu on cu.id = c.patient_id where cu.wa_id = $1 and m.direction = 'outbound' order by m.created_at desc limit 1", [wa])).rows[0]?.body;

describe("what the assistant may use", () => {
  it("excludes drafts, archived, staff-only, expired and not-yet-effective items", async () => {
    await seed({ category: "faqs", title: "Visible FAQ", body: "You can see this." });
    await seed({ category: "faqs", title: "Draft FAQ", body: "Never published.", status: "draft" });
    await seed({ category: "faqs", title: "Archived FAQ", body: "Gone.", status: "archived" });
    await seed({ category: "faqs", title: "Staff only FAQ", body: "Internal.", aiVisible: false });
    await seed({ category: "faqs", title: "Expired FAQ", body: "Old.", expiresOn: days(-1) });
    await seed({ category: "faqs", title: "Future FAQ", body: "Soon.", effectiveFrom: days(1) });
    await seed({ category: "faqs", title: "Ends today FAQ", body: "Still valid today.", expiresOn: TODAY });
    const k = await know(A.practiceId);
    expect(k.faqs.map((f) => f.question).sort()).toEqual(["Ends today FAQ", "Visible FAQ"]);
  });

  it("services follow the same rules (draft, archived, staff-only, expired, not offered)", async () => {
    const add = (name: string, extra: string) => db.query(`insert into services (practice_id, name, price_cents, version_no ${extra.split("|")[0]}) values ($1, $2, 100, 1 ${extra.split("|")[1] ?? ""})`, [A.practiceId, name]);
    await add("Service ok", "|");
    await add("Service staff only", ", ai_visible|, false");
    await add("Service expired", ", expires_on|, '2020-01-01'");
    await add("Service not offered", ", is_active|, false");
    await add("Service archived", ", status|, 'archived'");
    await add("Service draft", ", status|, 'draft'");
    expect((await know(A.practiceId)).services.map((s) => s.name).sort()).toEqual(["Routine Check-up", "Service ok"]);
  });

  it("quote-only wording (aftercare, preparation, treatments) is NEVER used until a clinician has reviewed it", async () => {
    await seed({ category: "aftercare", title: "Unreviewed aftercare", body: "Unreviewed wording about aftercare." });
    await seed({ category: "preparation", title: "Unreviewed prep", slot: "appointment_preparation", body: "Unreviewed preparation wording." });
    await seed({ category: "treatments", title: "Unreviewed treatment", body: "Unreviewed treatment description." });
    const k = await know(A.practiceId, ["aftercare", "preparation", "treatment"]);
    expect(JSON.stringify(k)).not.toMatch(/Unreviewed/);
    expect(k.settings.appointmentPreparation).toBeNull();
    // the assistant does not say it either
    const wa = customer();
    await p.send({ phoneNumberId: PN_A, from: wa, text: "what aftercare do you give?" });
    expect(await lastReply(wa)).not.toMatch(/Unreviewed/);
  });

  it("reviewed quote-only wording is used, labelled verbatim-only, and quoted exactly", async () => {
    await seed({ category: "aftercare", title: "Reviewed aftercare sheet", body: "Please follow the aftercare sheet you were given.", reviewed: true, keywords: "aftercare sheet" });
    const k = await know(A.practiceId, ["aftercare", "sheet"]);
    expect(k.entries).toEqual(expect.arrayContaining([expect.objectContaining({ title: "Reviewed aftercare sheet", verbatimOnly: true, categoryLabel: "Aftercare" })]));
    const wa = customer();
    await p.send({ phoneNumberId: PN_A, from: wa, text: "do you have an aftercare sheet?" });
    expect(await lastReply(wa)).toContain("Please follow the aftercare sheet you were given.");
  });

  it("an organisation-shared item reaches every practice of the organisation, but not another organisation", async () => {
    await insertItem(db, A.organisationId, A.practiceId, { category: "policies", slot: "complaints_policy", title: "Complaints", body: "Group complaints policy shared by every practice.", scope: "shared" });
    await insertItem(db, A.organisationId, A.practiceId, { category: "policies", slot: "refund_policy", title: "Refund policy", body: "Group refund policy.", scope: "shared" });
    expect(JSON.stringify(await know(A.practiceId, ["complaints"]))).toContain("Group complaints policy");
    expect(JSON.stringify(await know(A2.practiceId, ["complaints"]))).toContain("Group complaints policy");
    expect((await know(A.practiceId)).settings.refundPolicy).toBe("Group refund policy.");
    expect((await know(A2.practiceId)).settings.refundPolicy).toBe("Group refund policy.");
    expect(JSON.stringify(await know(B.practiceId, ["complaints"]))).not.toContain("Group complaints policy");
    expect((await know(B.practiceId)).settings.refundPolicy).toBeNull();
  });

  it("a practice item overrides a shared item with the same slot, and a location item overrides both at that location only", async () => {
    await seed({ category: "policies", slot: "deposit_policy", title: "Deposit policy", body: "Practice deposit: 20 pounds." });
    await insertItem(db, A.organisationId, A.practiceId, { category: "policies", slot: "deposit_policy", title: "Deposit policy", body: "Group deposit: 10 pounds.", scope: "shared" });
    expect((await know(A.practiceId)).settings.depositPolicy).toBe("Practice deposit: 20 pounds.");
    expect((await know(A2.practiceId)).settings.depositPolicy).toBe("Group deposit: 10 pounds.");

    // The assistant answers for the PRIMARY location: an item for another site is not used; one for the primary site wins.
    await seed({ category: "policies", slot: "deposit_policy", title: "Deposit policy", body: "North site deposit: none.", scope: { locationId: secondLocation } });
    expect((await know(A.practiceId)).settings.depositPolicy).toBe("Practice deposit: 20 pounds.");
    await seed({ category: "policies", slot: "deposit_policy", title: "Deposit policy", body: "Primary site deposit: 5 pounds.", scope: { locationId: A.locationId } });
    expect((await know(A.practiceId)).settings.depositPolicy).toBe("Primary site deposit: 5 pounds.");
  });

  it("an explicit override (no slot) hides the broader item at the overriding location", async () => {
    const broad = await seed({ category: "faqs", title: "Opening on bank holidays?", body: "We are closed on bank holidays." });
    expect((await know(A.practiceId)).faqs.map((f) => f.answer)).toContain("We are closed on bank holidays.");
    await seed({ category: "faqs", title: "Opening on bank holidays?", body: "The primary site opens on bank holidays.", scope: { locationId: A.locationId }, overridesItemId: broad });
    const answers = (await know(A.practiceId)).faqs.map((f) => f.answer);
    expect(answers).toContain("The primary site opens on bank holidays.");
    expect(answers).not.toContain("We are closed on bank holidays.");
  });

  it("an item cannot be overridden by an item the database refuses (wrong scope or category)", async () => {
    const f = await seed({ category: "faqs", title: "Scope check", body: "x" });
    await expect(seed({ category: "policies", title: "Wrong category", body: "x", scope: { locationId: A.locationId }, overridesItemId: f })).rejects.toThrow(/same category/);
    await expect(seed({ category: "faqs", title: "Same scope", body: "x", overridesItemId: f })).rejects.toThrow(/broader scope/);
  });

  it("one practice's knowledge never appears in another practice's answers", async () => {
    await seed({ category: "promotions", title: "Elm-only offer", body: "Elm Street exclusive whitening offer." });
    expect(JSON.stringify(await know(B.practiceId, ["offer", "whitening"]))).not.toMatch(/Elm Street exclusive/);
    expect(JSON.stringify(await know(A2.practiceId, ["offer", "whitening"]))).not.toMatch(/Elm Street exclusive/);
  });
});

describe("TypeScript and SQL agree on what the assistant may use", () => {
  it("resolveForAssistant returns exactly the ids ai_knowledge_items() returns, and the same for services", async () => {
    // A mixed bag on a fresh practice so earlier tests cannot interfere.
    const C = await createPracticeWithOwner(db, "Agreement Dental");
    const loc2 = (await db.query<{ id: string }>("insert into locations (practice_id, name) values ($1, 'Second') returning id", [C.practiceId])).rows[0].id;
    const mk = (it: SeedItem) => insertItem(db, C.organisationId, C.practiceId, it);
    const first = await mk({ category: "faqs", title: "Base", body: "b" });
    await mk({ category: "faqs", title: "Draft", body: "d", status: "draft" });
    await mk({ category: "faqs", title: "Archived", body: "a", status: "archived" });
    await mk({ category: "faqs", title: "Staff", body: "s", aiVisible: false });
    await mk({ category: "faqs", title: "Expired", body: "e", expiresOn: days(-3) });
    await mk({ category: "faqs", title: "Future", body: "f", effectiveFrom: days(3) });
    await mk({ category: "faqs", title: "Window", body: "w", effectiveFrom: days(-3), expiresOn: days(3) });
    await mk({ category: "aftercare", title: "Unreviewed", body: "u" });
    await mk({ category: "aftercare", title: "Reviewed", body: "r", reviewed: true });
    await mk({ category: "treatments", title: "Unreviewed treatment", body: "t" });
    await mk({ category: "policies", slot: "cancellation_policy", title: "Cancel", body: "practice" });
    await mk({ category: "policies", slot: "cancellation_policy", title: "Cancel", body: "shared", scope: "shared" });
    await mk({ category: "policies", slot: "cancellation_policy", title: "Cancel", body: "loc1", scope: { locationId: C.locationId } });
    await mk({ category: "policies", slot: "cancellation_policy", title: "Cancel", body: "loc2", scope: { locationId: loc2 } });
    await mk({ category: "faqs", title: "Override", body: "o", scope: { locationId: loc2 }, overridesItemId: first });
    await mk({ category: "payment_options", slot: "payment_methods", title: "Pay", body: "shared pay", scope: "shared" });
    await mk({ category: "payment_options", slot: "payment_methods", title: "Pay", body: "draft pay", status: "draft" });
    for (const [n, extra] of [["ok", ""], ["staff", ", ai_visible"], ["expired", ", expires_on"], ["off", ", is_active"], ["draft", ", status"], ["archived", ", status"]] as const) {
      const val = n === "staff" ? "false" : n === "expired" ? "'2020-01-01'" : n === "off" ? "false" : n === "draft" ? "'draft'" : n === "archived" ? "'archived'" : null;
      await db.query(`insert into services (practice_id, name, price_cents, version_no${extra}) values ($1, $2, 100, 1${val ? `, ${val}` : ""})`, [C.practiceId, `Svc ${n}`]);
    }
    await db.query("insert into services (practice_id, name, price_cents, version_no, location_id) values ($1, 'Svc loc2', 100, 1, $2)", [C.practiceId, loc2]);

    const cats = (await db.query<{ key: string; label: string; ai_handling: "answer" | "quote_only" }>("select key, label, ai_handling from knowledge_categories")).rows;
    const categories: CategoryMap = Object.fromEntries(cats.map((c) => [c.key, { label: c.label, aiHandling: c.ai_handling }]));
    const itemRows = (await db.query<Record<string, unknown>>("select *, effective_from::text as effective_from, expires_on::text as expires_on, clinically_reviewed_on::text as clinically_reviewed_on from knowledge_items where organisation_id = $1 and (practice_id is null or practice_id = $2)", [C.organisationId, C.practiceId])).rows;
    const serviceRows = (await db.query<Record<string, unknown>>("select *, effective_from::text as effective_from, expires_on::text as expires_on from services where practice_id = $1", [C.practiceId])).rows;

    for (const locationId of [C.locationId, loc2, null]) {
      const sqlItems = (await db.query<{ id: string }>("select id from public.ai_knowledge_items($1, $2)", [C.practiceId, locationId])).rows.map((r) => r.id).sort();
      const sqlServices = (await db.query<{ id: string }>("select id from public.ai_services($1, $2)", [C.practiceId, locationId])).rows.map((r) => r.id).sort();
      const ts = resolvePreview(itemRows.map((r) => itemFromDb(r, categories)), serviceRows.map((r) => serviceFromDb(r)), { today: TODAY, locationId });
      expect(ts.items.map((i) => i.id).sort(), `items at ${locationId}`).toEqual(sqlItems);
      expect(ts.services.map((s) => s.id).sort(), `services at ${locationId}`).toEqual(sqlServices);
      expect(resolveForAssistant(itemRows.map((r) => itemFromDb(r, categories)), { today: TODAY, locationId }).length).toBe(sqlItems.length);
    }
    // sanity: the scenario really exercises the rules
    const atLoc1 = (await db.query<{ id: string }>("select id from public.ai_knowledge_items($1, $2)", [C.practiceId, C.locationId])).rows.length;
    expect(atLoc1).toBeGreaterThan(3);
    expect(atLoc1).toBeLessThan(itemRows.length);
  });
});
