import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { randomUUID } from "node:crypto";
import { applyMigrationsAfter, as, createTestDb } from "../helpers/pg";

/**
 * The salon -> organisation/practice/location migration must keep an existing (salon-era) database
 * working: nothing lost, owners become organisation owners, admins become practice managers, staff
 * become receptionists, addresses move to a primary location. Builds the old schema from the real
 * migrations 1-9, inserts data, then applies migrations 10 and 11.
 */
const LAST_SALON_MIGRATION = "20261127000009";

let db: PGlite;
const ids = { salon: randomUUID(), owner: randomUUID(), admin: randomUUID(), staff: randomUUID(), outsider: randomUUID(), salon2: randomUUID(), owner2: randomUUID() };
const q = <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params: unknown[] = []) => db.query<T>(sql, params);

beforeAll(async () => {
  db = await createTestDb(LAST_SALON_MIGRATION);
  for (const [name, id] of Object.entries({ owner: ids.owner, admin: ids.admin, staff: ids.staff, owner2: ids.owner2 })) {
    await q("insert into auth.users (id, email) values ($1, $2)", [id, `${name}@example.com`]);
  }
  await q(`insert into salons (id, name, category, phone, timezone, currency, opening_hours, address_line1, address_line2, city, postcode)
           values ($1, 'Old Glow Studio', 'nails', '+441132345678', 'Europe/London', 'GBP', '{"mon":{"open":"09:00","close":"17:00"}}', '12 High Street', 'Unit 2', 'Leeds', 'LS1 4AB')`, [ids.salon]);
  await q("insert into salons (id, name, category) values ($1, 'Other Salon', 'hair')", [ids.salon2]);
  await q("insert into salon_settings (salon_id, ai_enabled, notification_emails) values ($1, true, '{a@example.com}'), ($2, true, '{}')", [ids.salon, ids.salon2]);
  await q("insert into salon_members (salon_id, user_id, role) values ($1,$2,'owner'), ($1,$3,'admin'), ($1,$4,'staff'), ($5,$6,'owner')", [ids.salon, ids.owner, ids.admin, ids.staff, ids.salon2, ids.owner2]);
  await q("insert into services (salon_id, name, price_cents) values ($1, 'Gel Manicure', 3500)", [ids.salon]);
  await q("insert into faqs (salon_id, question, answer) values ($1, 'Parking?', 'Yes')", [ids.salon]);
  const cust = (await q<{ id: string }>("insert into customers (salon_id, wa_id, name) values ($1, '447700900001', 'Pat') returning id", [ids.salon])).rows[0].id;
  const conv = (await q<{ id: string }>("insert into conversations (salon_id, customer_id) values ($1, $2) returning id", [ids.salon, cust])).rows[0].id;
  await q("insert into messages (salon_id, conversation_id, direction, sender_type, body) values ($1, $2, 'inbound', 'customer', 'hello')", [ids.salon, conv]);
  await q("insert into handoffs (salon_id, conversation_id, reason) values ($1, $2, 'allergy_or_reaction')", [ids.salon, conv]);
  await q("insert into whatsapp_accounts (salon_id, phone_number_id, access_token_encrypted) values ($1, 'pn-1', 'v1:secret')", [ids.salon]);
  await q("insert into appointment_requests (salon_id, customer_id, conversation_id, customer_name, whatsapp_number, service_name, preferred_date, preferred_time) values ($1,$2,$3,'Pat','447700900001','Gel','2027-02-01','10:00')", [ids.salon, cust, conv]);

  await applyMigrationsAfter(db, LAST_SALON_MIGRATION);
});
afterAll(async () => { await db.close(); });

describe("legacy salon data after the dental migrations", () => {
  it("each salon becomes a practice with its own organisation (same id) and keeps its name and settings", async () => {
    const r = await q<{ id: string; name: string; organisation_id: string }>("select id, name, organisation_id from practices order by name");
    expect(r.rows).toEqual([
      { id: ids.salon, name: "Old Glow Studio", organisation_id: ids.salon },
      { id: ids.salon2, name: "Other Salon", organisation_id: ids.salon2 },
    ]);
    expect((await q<{ name: string }>("select name from organisations where id = $1", [ids.salon])).rows[0].name).toBe("Old Glow Studio");
    expect((await q("select notification_emails from practice_settings where practice_id = $1", [ids.salon])).rows[0]).toEqual({ notification_emails: ["a@example.com"] });
  });

  it("moves the address, phone and opening hours to one primary location", async () => {
    const r = await q("select name, is_primary, address_line1, address_line2, city, postcode, phone, opening_hours from locations where practice_id = $1", [ids.salon]);
    expect(r.rows).toEqual([{
      name: "Old Glow Studio", is_primary: true, address_line1: "12 High Street", address_line2: "Unit 2", city: "Leeds",
      postcode: "LS1 4AB", phone: "+441132345678", opening_hours: { mon: { open: "09:00", close: "17:00" } },
    }]);
    expect((await q("select 1 from locations where practice_id = $1 and is_primary", [ids.salon2])).rows).toHaveLength(1);
  });

  it("drops the salon-only columns", async () => {
    const cols = (await q<{ column_name: string }>("select column_name from information_schema.columns where table_name = 'practices' and table_schema = 'public'")).rows.map((c) => c.column_name);
    for (const gone of ["category", "address_line1", "address_line2", "city", "postcode", "phone", "email", "website", "opening_hours"]) expect(cols).not.toContain(gone);
    expect(cols).toEqual(expect.arrayContaining(["organisation_id", "name", "timezone", "currency"]));
  });

  it("maps owner -> organisation owner, admin -> practice manager, staff -> receptionist", async () => {
    const orgMembers = (await q<{ user_id: string; role: string }>("select user_id, role from organisation_members where organisation_id = $1", [ids.salon])).rows;
    expect(orgMembers).toEqual([{ user_id: ids.owner, role: "organisation_owner" }]);
    const members = (await q<{ user_id: string; role: string; all_locations: boolean; status: string }>("select user_id, role, all_locations, status from practice_members where practice_id = $1 order by role", [ids.salon])).rows;
    expect(members).toEqual([
      { user_id: ids.admin, role: "practice_manager", all_locations: true, status: "active" },
      { user_id: ids.staff, role: "receptionist", all_locations: true, status: "active" },
    ]);
  });

  it("keeps every data row, renamed to practice_id", async () => {
    for (const [table, n] of [["services", 1], ["faqs", 1], ["patients", 1], ["conversations", 1], ["messages", 1], ["handoffs", 1], ["appointment_requests", 1], ["whatsapp_accounts", 1]] as const) {
      expect((await q(`select 1 from ${table} where practice_id = $1`, [ids.salon])).rows, table).toHaveLength(n);
    }
    expect((await q("select reason from handoffs where practice_id = $1", [ids.salon])).rows).toEqual([{ reason: "clinical_concern" }]);
  });

  it("old users keep working under the new RLS", async () => {
    const asUser = <T,>(id: string, fn: () => Promise<T>) => as(db, { kind: "user", id }, fn);
    // the former owner reaches the practice through the organisation
    expect((await asUser(ids.owner, () => q("select 1 from practices"))).rows).toHaveLength(1);
    // the former admin can manage settings; the former staff member cannot, but can read
    expect((await asUser(ids.admin, () => q("update practice_settings set ai_enabled = false where practice_id = $1", [ids.salon]))).affectedRows).toBe(1);
    expect((await asUser(ids.staff, () => q("update practice_settings set ai_enabled = true where practice_id = $1", [ids.salon]))).affectedRows).toBe(0);
    expect((await asUser(ids.staff, () => q("select 1 from services where practice_id = $1", [ids.salon]))).rows).toHaveLength(1);
    // and nobody crosses over to the other salon
    expect((await asUser(ids.admin, () => q("select 1 from services where practice_id = $1", [ids.salon2]))).rows).toHaveLength(0);
    expect((await asUser(ids.owner2, () => q("select 1 from practices where id = $1", [ids.salon]))).rows).toHaveLength(0);
  });

  it("the old salon functions are gone and the new ones work for migrated data", async () => {
    await expect(q("select public.create_salon_with_owner('x','y')")).rejects.toThrow(/does not exist/);
    const r = await as(db, { kind: "service" }, () => q<{ r: { duplicate: boolean } }>(
      "select public.ingest_inbound_message($1, 'evt-1', '447700900002', 'New Patient', 'wamid.new', 'text', 'Hi', now(), '{}') as r", [ids.salon]));
    expect(r.rows[0].r.duplicate).toBe(false);
  });
});
