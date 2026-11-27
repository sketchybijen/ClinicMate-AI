import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createSalonWithOwner, createTestDb } from "../helpers/pg";
import { createPipeline, type Pipeline } from "../helpers/pg-pipeline";
import { MockAiProvider } from "@/lib/ai/providers/mock";
import { SAMPLE_ENTRIES, SAMPLE_FAQS, SAMPLE_HOURS, SAMPLE_SERVICES, SAMPLE_SETTINGS } from "@/lib/ai/sample-data";
import { openingHoursSchema } from "@/lib/validation/salon";
import { encryptSecret } from "@/lib/security/crypto";
import { randomBytes } from "node:crypto";

let db: PGlite;
let salonId: string;
let p: Pipeline;
const PN = "100000000000077";
let seq = 0;
const customer = () => `4477009${String(900 + ++seq).padStart(5, "0")}`.slice(0, 12);

beforeAll(async () => {
  process.env.WHATSAPP_TOKEN_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
  db = await createTestDb();
  ({ salonId } = await createSalonWithOwner(db, "Sample Salon"));
  // Exactly what seedSampleKnowledge() inserts, written as SQL so the REAL database constraints judge it.
  for (const s of SAMPLE_SERVICES) {
    await db.query("insert into services (salon_id, name, category, description, price_cents, price_is_from, duration_minutes, sort_order, keywords) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
      [salonId, s.name, s.category, s.description, s.price_cents, s.price_is_from, s.duration_minutes, s.sort_order, s.keywords]);
  }
  for (const f of SAMPLE_FAQS) await db.query("insert into faqs (salon_id, question, answer, sort_order) values ($1,$2,$3,$4)", [salonId, f.question, f.answer, f.sort_order]);
  for (const e of SAMPLE_ENTRIES) await db.query("insert into knowledge_entries (salon_id, kind, title, body, keywords, sort_order) values ($1,$2,$3,$4,$5,$6)", [salonId, e.kind, e.title, e.body, e.keywords, e.sort_order]);
  for (const [col, value] of Object.entries(SAMPLE_SETTINGS)) await db.query(`update salon_settings set ${col} = $2 where salon_id = $1`, [salonId, value]);
  await db.query("update salons set opening_hours = $2::jsonb where id = $1", [salonId, JSON.stringify(SAMPLE_HOURS)]);
  await db.query("insert into whatsapp_accounts (salon_id, phone_number_id, access_token_encrypted) values ($1,$2,$3)", [salonId, PN, encryptSecret("SIMULATOR-NOT-A-REAL-CREDENTIAL")]);
  p = createPipeline(db, new MockAiProvider());
});
afterAll(async () => { await db.close(); });

const lastReply = async (wa: string) =>
  (await db.query<{ body: string }>("select m.body from messages m join conversations c on c.id = m.conversation_id join customers cu on cu.id = c.customer_id where cu.wa_id = $1 and m.direction = 'outbound' order by m.created_at desc limit 1", [wa])).rows[0]?.body;

describe("sample salon data", () => {
  it("is valid against the real database constraints and the opening-hours schema", async () => {
    expect(openingHoursSchema.safeParse(SAMPLE_HOURS).success).toBe(true);
    const n = await db.query<{ s: string; f: string }>("select (select count(*) from services where salon_id = $1)::text as s, (select count(*) from faqs where salon_id = $1)::text as f", [salonId]);
    expect(n.rows[0]).toEqual({ s: String(SAMPLE_SERVICES.length), f: String(SAMPLE_FAQS.length) });
  });

  it("lets the receptionist answer correctly end to end", async () => {
    const wa = customer();
    const ask = async (text: string) => { await p.send({ phoneNumberId: PN, from: wa, text }); return (await lastReply(wa))!; };
    expect(await ask("How much is a gel pedicure?")).toContain("Gel Pedicure is £40 and takes about 60 minutes.");
    expect(await ask("Do you take walk-ins?")).toBe("Yes, subject to availability, but booking ahead is best.");
    expect(await ask("What are your opening hours?")).toContain("Thu: 09:00-19:00");
    expect(await ask("do you take a deposit?")).toBe(SAMPLE_SETTINGS.deposit_policy);   // quoted verbatim, so it passes validation
    expect(await ask("how long do gel nails last")).toContain("two to three weeks");
    expect(await ask("where can I park?")).toBe(SAMPLE_SETTINGS.parking_directions);
    expect(await ask("do you take cards?")).toBe(SAMPLE_SETTINGS.payment_methods);
    expect(await ask("is there a student discount?")).toContain(SAMPLE_ENTRIES[0].body);
    expect(await ask("how much for acrylic refills?")).toContain("Acrylic Infills is £30");
    expect(await ask("how much is the nail art consultation")).toMatch(/don't have/);   // no price listed: never invented
  });

  it("completes a booking from the sample services", async () => {
    const wa = customer();
    await p.send({ phoneNumberId: PN, from: wa, text: "Hi I'm Maya, can I book a classic manicure tomorrow at 11am" });
    const r = await db.query<{ status: string; service_name: string; customer_name: string }>("select status, service_name, customer_name from appointment_requests where whatsapp_number = $1", [wa]);
    expect(r.rows).toEqual([{ status: "PENDING", service_name: "Classic Manicure", customer_name: "Maya" }]);
  });
});
