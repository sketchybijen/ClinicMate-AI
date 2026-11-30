import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createTestDb, createMember, createPracticeWithOwner, createUser, type TestPractice } from "../helpers/pg";

let db: PGlite;
let A: TestPractice;
let B: TestPractice;
const ids: Record<string, string> = {};

/** Seed one row of everything for a practice using the service role (as the server would). */
async function seedPractice(practiceId: string, tag: string) {   // organisation_id is derived by a trigger
  const out: Record<string, string> = {};
  await as(db, { kind: "service" }, async () => {
    const svc = await db.query<{ id: string }>(
      "insert into services (practice_id, name, price_cents) values ($1, $2, 3500) returning id",
      [practiceId, `${tag} Routine Check-up`],
    );
    out.service = svc.rows[0].id;
    await db.query("insert into knowledge_items (practice_id, category, title, body, status) values ($1, 'faqs', $2, $3, 'published')", [
      practiceId, `${tag} Do you take walk-ins?`, `${tag} Yes, subject to availability.`,
    ]);
    const cust = await db.query<{ id: string }>(
      "insert into patients (practice_id, wa_id, name) values ($1, $2, $3) returning id",
      [practiceId, `4477${tag === "A" ? "1" : "2"}00000`, `${tag} customer`],
    );
    out.customer = cust.rows[0].id;
    const conv = await db.query<{ id: string }>(
      "insert into conversations (practice_id, patient_id, last_message_at) values ($1, $2, now()) returning id",
      [practiceId, out.customer],
    );
    out.conversation = conv.rows[0].id;
    const msg = await db.query<{ id: string }>(
      `insert into messages (practice_id, conversation_id, direction, sender_type, wa_message_id, body)
       values ($1, $2, 'inbound', 'customer', $3, 'hello') returning id`,
      [practiceId, out.conversation, `wamid.${tag}`],
    );
    out.message = msg.rows[0].id;
    const appt = await db.query<{ id: string }>(
      `insert into appointment_requests (practice_id, patient_id, conversation_id, customer_name,
         whatsapp_number, service_name, preferred_date, preferred_time)
       values ($1, $2, $3, 'Jo', '447700000000', 'Check-up', '2027-01-10', '14:00') returning id`,
      [practiceId, out.customer, out.conversation],
    );
    out.appointment = appt.rows[0].id;
    const ho = await db.query<{ id: string }>(
      "insert into handoffs (practice_id, conversation_id, reason) values ($1, $2, 'complaint') returning id",
      [practiceId, out.conversation],
    );
    out.handoff = ho.rows[0].id;
    await db.query(
      "insert into whatsapp_accounts (practice_id, phone_number_id, access_token_encrypted) values ($1, $2, 'v1:secret')",
      [practiceId, `pn-${tag}`],
    );
  });
  return out;
}

beforeAll(async () => {
  db = await createTestDb();
  A = await createPracticeWithOwner(db, "Practice A");
  B = await createPracticeWithOwner(db, "Practice B");
  ids.A = JSON.stringify(await seedPractice(A.practiceId, "A"));
  ids.B = JSON.stringify(await seedPractice(B.practiceId, "B"));
});
afterAll(async () => { await db.close(); });

const idsOf = (k: "A" | "B") => JSON.parse(ids[k]) as Record<string, string>;
const asA = <T,>(fn: () => Promise<T>) => as(db, { kind: "user", id: A.userId }, fn);

describe("onboarding", () => {
  it("creates organisation, practice, primary location, owner membership and default settings", async () => {
    const r = await db.query("select role from organisation_members where organisation_id = $1 and user_id = $2", [A.organisationId, A.userId]);
    expect(r.rows).toEqual([{ role: "organisation_owner" }]);
    const loc = await db.query("select name, is_primary, address_line1, postcode from locations where practice_id = $1", [A.practiceId]);
    expect(loc.rows).toEqual([{ name: "Practice A", is_primary: true, address_line1: "1 High St", postcode: "SW1A 1AA" }]);
    // the owner gets access through the organisation, not a practice_members row
    expect((await db.query("select 1 from practice_members where practice_id = $1", [A.practiceId])).rows).toHaveLength(0);
    const s = await db.query("select ai_enabled from practice_settings where practice_id = $1", [A.practiceId]);
    expect(s.rows).toEqual([{ ai_enabled: true }]);
  });

  it("copies the owner's name onto their profile and creates the profile on signup", async () => {
    const r = await db.query<{ full_name: string }>("select full_name from users where id = $1", [A.userId]);
    expect(r.rows[0].full_name).toBe("Owner");
  });

  it("refuses a second organisation for the same user", async () => {
    await expect(asA(() => db.query("select public.create_organisation_with_practice('Another', 'Another', 'a', null, 'b', 'SW1A 1AA')"))).rejects.toThrow(/already belongs/);
  });

  it("refuses unauthenticated onboarding", async () => {
    await expect(as(db, { kind: "anon" }, () => db.query("select public.create_organisation_with_practice('X', 'X', 'a', null, 'b', 'SW1A 1AA')"))).rejects.toThrow();
  });

  it("enforces UK postcode and E.164 phone formats in the database", async () => {
    const u = await createUser(db, "fmt@example.com");
    const run = (pc: string, phone: string | null) => as(db, { kind: "user", id: u }, () =>
      db.query("select public.create_organisation_with_practice('X', 'X', 'a', null, 'b', $1, $2)", [pc, phone]));
    await expect(run("12345", null)).rejects.toThrow(/locations_postcode_format/);
    await expect(run("SW1A 1AA", "07912 345678")).rejects.toThrow(/locations_phone_uk_e164/);
    await expect(run("SW1A 1AA", "+12025550123")).rejects.toThrow(/locations_phone_uk_e164/);
    await expect(run("SW1A 1AA", "+447912345678")).resolves.toBeTruthy();
  });
});

describe("tenant isolation (Practice A user vs Practice B data)", () => {
  // table -> [column holding the tenant key, which id to use]
  const tables: [string, string, "practice" | "organisation"][] = [
    ["organisations", "id", "organisation"], ["organisation_members", "organisation_id", "organisation"],
    ["practices", "id", "practice"], ["locations", "practice_id", "practice"], ["practice_settings", "practice_id", "practice"],
    ["patients", "practice_id", "practice"], ["conversations", "practice_id", "practice"], ["messages", "practice_id", "practice"],
    ["services", "practice_id", "practice"], ["knowledge_items", "practice_id", "practice"], ["appointment_requests", "practice_id", "practice"],
    ["handoffs", "practice_id", "practice"],
  ];
  const keyOf = (p: TestPractice, kind: "practice" | "organisation") => (kind === "practice" ? p.practiceId : p.organisationId);

  for (const [table, col, kind] of tables) {
    it(`cannot read Practice B rows in ${table}`, async () => {
      const r = await asA(() => db.query(`select 1 from ${table} where ${col} = $1`, [keyOf(B, kind)]));
      expect(r.rows).toHaveLength(0);
    });
    it(`can read own rows in ${table}`, async () => {
      const r = await asA(() => db.query(`select 1 from ${table} where ${col} = $1`, [keyOf(A, kind)]));
      expect(r.rows.length).toBeGreaterThan(0);
    });
  }

  it("cannot read Practice B's whatsapp account status", async () => {
    const r = await asA(() => db.query("select id from whatsapp_accounts where practice_id = $1", [B.practiceId]));
    expect(r.rows).toHaveLength(0);
  });

  it("cannot see Practice B owner's profile", async () => {
    const r = await asA(() => db.query("select id from users where id = $1", [B.userId]));
    expect(r.rows).toHaveLength(0);
  });

  it("cannot insert a service into Practice B", async () => {
    await expect(asA(() => db.query("insert into services (practice_id, name) values ($1, 'Evil')", [B.practiceId]))).rejects.toThrow(/row-level security/);
  });

  it("cannot update or delete Practice B's service (0 rows affected)", async () => {
    const { service } = idsOf("B");
    // Live columns are no longer directly updatable by anyone (edits go through drafts); and the draft
    // column of another practice's row is invisible to RLS, so that update affects nothing either.
    await expect(asA(() => db.query("update services set name = 'pwned' where id = $1", [service]))).rejects.toThrow(/permission denied/);
    const upd = await asA(() => db.query("update services set draft = '{\"name\":\"pwned\"}'::jsonb where id = $1", [service]));
    expect(upd.affectedRows).toBe(0);
    const del = await asA(() => db.query("delete from services where id = $1", [service]));
    expect(del.affectedRows).toBe(0);
    const still = await db.query<{ name: string }>("select name from services where id = $1", [service]);
    expect(still.rows[0].name).toBe("B Routine Check-up");
  });

  it("cannot pause Practice B's conversation or change its appointment status", async () => {
    const { conversation, appointment, handoff } = idsOf("B");
    expect((await asA(() => db.query("update conversations set ai_paused = true where id = $1", [conversation]))).affectedRows).toBe(0);
    expect((await asA(() => db.query("update appointment_requests set status = 'CONFIRMED' where id = $1", [appointment]))).affectedRows).toBe(0);
    expect((await asA(() => db.query("update handoffs set status = 'resolved' where id = $1", [handoff]))).affectedRows).toBe(0);
  });

  it("cannot move its own service into Practice B by editing practice_id (column not grantable)", async () => {
    const { service } = idsOf("A");
    await expect(asA(() => db.query("update services set practice_id = $1 where id = $2", [B.practiceId, service]))).rejects.toThrow(/permission denied/);
  });

  it("cannot add itself to Practice B's team", async () => {
    // Direct inserts are not granted at all; the only door is add_practice_member(), which checks permission.
    await expect(asA(() => db.query("insert into practice_members (practice_id, user_id, role) values ($1, $2, 'receptionist')", [B.practiceId, A.userId]))).rejects.toThrow(/permission denied/);
    await expect(asA(() => db.query("select public.add_practice_member($1, $2, 'receptionist')", [B.practiceId, "nobody@example.com"]))).rejects.toThrow(/permission/);
  });

  it("dashboard_summary for Practice B returns zeros for a Practice A user", async () => {
    const r = await asA(() => db.query<{ s: Record<string, number> }>("select public.dashboard_summary($1) as s", [B.practiceId]));
    expect(r.rows[0].s).toMatchObject({ total_enquiries: 0, pending_requests: 0, open_handoffs: 0 });
  });

  it("dashboard_summary for own practice counts rows", async () => {
    const r = await asA(() => db.query<{ s: Record<string, number> }>("select public.dashboard_summary($1) as s", [A.practiceId]));
    expect(r.rows[0].s).toMatchObject({ total_enquiries: 1, pending_requests: 1, open_handoffs: 1 });
  });

  it("search_knowledge is scoped to the requested practice and the caller's RLS", async () => {
    const own = await asA(() => db.query("select * from public.search_knowledge($1, null, array['walk'])", [A.practiceId]));
    expect(own.rows).toHaveLength(1);
    const foreign = await asA(() => db.query("select * from public.search_knowledge($1, null, array['walk'])", [B.practiceId]));
    expect(foreign.rows).toHaveLength(0);
  });
});

describe("credentials and server-only tables", () => {
  it("browser sessions can read WhatsApp connection status", async () => {
    const r = await asA(() => db.query("select phone_number_id, status from whatsapp_accounts where practice_id = $1", [A.practiceId]));
    expect(r.rows).toEqual([{ phone_number_id: "pn-A", status: "pending" }]);
  });

  it("browser sessions cannot read the encrypted access token", async () => {
    await expect(asA(() => db.query("select access_token_encrypted from whatsapp_accounts"))).rejects.toThrow(/permission denied/);
    await expect(asA(() => db.query("select * from whatsapp_accounts"))).rejects.toThrow(/permission denied/);
  });

  it("browser sessions cannot read the registration PIN or connection method columns", async () => {
    await expect(asA(() => db.query("select registration_pin_encrypted from whatsapp_accounts"))).rejects.toThrow(/permission denied/);
    await expect(asA(() => db.query("select connected_via from whatsapp_accounts"))).rejects.toThrow(/permission denied/);
  });

  it("browser sessions cannot write whatsapp_accounts", async () => {
    await expect(asA(() => db.query("update whatsapp_accounts set status = 'connected'"))).rejects.toThrow(/permission denied/);
    await expect(asA(() => db.query("insert into whatsapp_accounts (practice_id, phone_number_id, access_token_encrypted) values ($1, 'x', 'y')", [A.practiceId]))).rejects.toThrow(/permission denied/);
  });

  it("webhook_events and jobs are invisible to browser sessions", async () => {
    await expect(asA(() => db.query("select * from webhook_events"))).rejects.toThrow(/permission denied/);
    await expect(asA(() => db.query("select * from jobs"))).rejects.toThrow(/permission denied/);
    await expect(asA(() => db.query("select * from public.claim_jobs(1)"))).rejects.toThrow(/permission denied/);
    await expect(asA(() => db.query("select public.purge_expired_data()"))).rejects.toThrow(/permission denied/);
  });

  it("browser sessions cannot forge messages, patients, requests or handoffs", async () => {
    const { conversation, customer } = idsOf("A");
    await expect(asA(() => db.query("insert into messages (practice_id, conversation_id, direction, sender_type, body) values ($1, $2, 'inbound', 'customer', 'x')", [A.practiceId, conversation]))).rejects.toThrow(/permission denied/);
    await expect(asA(() => db.query("insert into patients (practice_id, wa_id) values ($1, '1')", [A.practiceId]))).rejects.toThrow(/permission denied/);
    await expect(asA(() => db.query("insert into appointment_requests (practice_id, patient_id, customer_name, whatsapp_number, service_name, preferred_date, preferred_time) values ($1,$2,'x','1','x','2027-01-01','x')", [A.practiceId, customer]))).rejects.toThrow(/permission denied/);
    await expect(asA(() => db.query("insert into handoffs (practice_id, conversation_id, reason) values ($1, $2, 'other')", [A.practiceId, conversation]))).rejects.toThrow(/permission denied/);
  });

  it("staff can change request status but not the customer's details", async () => {
    const { appointment } = idsOf("A");
    const ok = await asA(() => db.query("update appointment_requests set status = 'CONTACTED' where id = $1", [appointment]));
    expect(ok.affectedRows).toBe(1);
    await expect(asA(() => db.query("update appointment_requests set customer_name = 'Mallory' where id = $1", [appointment]))).rejects.toThrow(/permission denied/);
  });

  it("rejects invalid appointment statuses at the database", async () => {
    const { appointment } = idsOf("A");
    await expect(asA(() => db.query("update appointment_requests set status = 'BOOKED' where id = $1", [appointment]))).rejects.toThrow(/check/i);
  });
});

describe("anonymous access", () => {
  const tables = ["users", "organisations", "organisation_members", "practices", "locations", "practice_members", "practice_member_locations", "roles", "permissions", "role_permissions", "practice_settings", "whatsapp_accounts", "patients", "conversations", "messages", "services", "knowledge_items", "knowledge_categories", "knowledge_versions", "knowledge_publications", "appointment_requests", "handoffs", "webhook_events", "jobs"];
  for (const t of tables) {
    it(`anon cannot select from ${t}`, async () => {
      await expect(as(db, { kind: "anon" }, () => db.query(`select * from ${t}`))).rejects.toThrow(/permission denied/);
    });
  }
});

describe("roles (full matrix: tests/db/tenancy.test.ts)", () => {
  it("a receptionist can read knowledge but not edit it or settings, and can pause conversations", async () => {
    const staff = await createMember(db, { practiceId: A.practiceId, managerUserId: A.userId }, "receptionist");
    const asStaff = <T,>(fn: () => Promise<T>) => as(db, { kind: "user", id: staff }, fn);

    expect((await asStaff(() => db.query("select 1 from services where practice_id = $1", [A.practiceId]))).rows.length).toBeGreaterThan(0);
    await expect(asStaff(() => db.query("insert into services (practice_id, name) values ($1, 'x')", [A.practiceId]))).rejects.toThrow(/row-level security/);
    expect((await asStaff(() => db.query("update practice_settings set ai_enabled = false where practice_id = $1", [A.practiceId]))).affectedRows).toBe(0);
    const { conversation } = idsOf("A");
    expect((await asStaff(() => db.query("update conversations set ai_paused = true where id = $1", [conversation]))).affectedRows).toBe(1);
    await db.query("update conversations set ai_paused = false where id = $1", [conversation]);
  });

  it("a practice manager can add drafts but cannot manage another practice or mint an organisation owner", async () => {
    const manager = await createMember(db, { practiceId: A.practiceId, managerUserId: A.userId }, "practice_manager");
    const asManager = <T,>(fn: () => Promise<T>) => as(db, { kind: "user", id: manager }, fn);
    expect((await asManager(() => db.query("insert into services (practice_id, name) values ($1, 'Manager added')", [A.practiceId]))).affectedRows).toBe(1);
    await expect(asManager(() => db.query("insert into services (practice_id, name) values ($1, 'x')", [B.practiceId]))).rejects.toThrow(/row-level security/);
    // the role column only accepts practice roles
    await expect(db.query("insert into practice_members (practice_id, user_id, role) values ($1, $2, 'organisation_owner')", [A.practiceId, await createUser(db, "o2@example.com")])).rejects.toThrow(/check|violates/i);
    // the organisation owner cannot be removed by a manager (no delete grant on organisation_members)
    await expect(asManager(() => db.query("delete from organisation_members where user_id = $1", [A.userId]))).rejects.toThrow(/permission denied/);
  });
});

describe("deduplication constraints", () => {
  it("rejects a duplicate webhook event id", async () => {
    await db.query("insert into webhook_events (event_id, payload) values ('wamid.dup', '{}')");
    await expect(db.query("insert into webhook_events (event_id, payload) values ('wamid.dup', '{}')")).rejects.toThrow(/unique|duplicate/i);
  });

  it("rejects a duplicate wa_message_id within a practice", async () => {
    const { conversation } = idsOf("A");
    await expect(db.query(
      "insert into messages (practice_id, conversation_id, direction, sender_type, wa_message_id) values ($1, $2, 'inbound', 'customer', 'wamid.A')",
      [A.practiceId, conversation])).rejects.toThrow(/unique|duplicate/i);
  });

  it("allows only one AI reply per inbound message", async () => {
    const { conversation, message } = idsOf("A");
    const ins = () => db.query(
      "insert into messages (practice_id, conversation_id, direction, sender_type, in_reply_to, body) values ($1, $2, 'outbound', 'ai', $3, 'hi')",
      [A.practiceId, conversation, message]);
    await ins();
    await expect(ins()).rejects.toThrow(/unique|duplicate/i);
  });

  it("allows only one open handoff per conversation", async () => {
    const { conversation } = idsOf("A");
    await expect(db.query("insert into handoffs (practice_id, conversation_id, reason) values ($1, $2, 'other')", [A.practiceId, conversation])).rejects.toThrow(/unique|duplicate/i);
  });
});

describe("job queue", () => {
  it("claims a job once, and not again while it is being processed", async () => {
    await db.query("insert into jobs (type, payload, dedupe_key) values ('t', '{}', 'k1')");
    const first = await as(db, { kind: "service" }, () => db.query("select * from public.claim_jobs(5)"));
    expect(first.rows).toHaveLength(1);
    const second = await as(db, { kind: "service" }, () => db.query("select * from public.claim_jobs(5)"));
    expect(second.rows).toHaveLength(0);
  });

  it("rejects duplicate dedupe keys", async () => {
    await expect(db.query("insert into jobs (type, payload, dedupe_key) values ('t', '{}', 'k1')")).rejects.toThrow(/unique|duplicate/i);
  });

  it("re-claims a failed job once it is due, and stops after max_attempts", async () => {
    await db.query("insert into jobs (type, status, attempts, max_attempts, dedupe_key) values ('t', 'failed', 4, 5, 'k2')");
    expect((await as(db, { kind: "service" }, () => db.query("select * from public.claim_jobs(5)"))).rows).toHaveLength(1);
    await db.query("update jobs set status = 'failed' where dedupe_key = 'k2'");
    expect((await as(db, { kind: "service" }, () => db.query("select * from public.claim_jobs(5)"))).rows).toHaveLength(0);
  });
});

describe("retention", () => {
  it("purges conversations older than the practice's retention window, keeps recent ones", async () => {
    const { conversation } = idsOf("B");
    await db.query("update practice_settings set data_retention_days = 30 where practice_id = $1", [B.practiceId]);
    await db.query("update conversations set last_message_at = now() - interval '60 days' where id = $1", [conversation]);
    const r = await as(db, { kind: "service" }, () => db.query<{ r: { conversations: number } }>("select public.purge_expired_data() as r"));
    expect(r.rows[0].r.conversations).toBe(1);
    const left = await db.query("select 1 from conversations where practice_id = $1", [A.practiceId]);
    expect(left.rows).toHaveLength(1);
  });
});
