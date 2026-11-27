import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createTestDb, createSalonWithOwner, createUser } from "../helpers/pg";

let db: PGlite;
let A: { userId: string; salonId: string };
let B: { userId: string; salonId: string };
const ids: Record<string, string> = {};

/** Seed one row of everything for a salon using the service role (as the server would). */
async function seedSalon(salonId: string, tag: string) {
  const out: Record<string, string> = {};
  await as(db, { kind: "service" }, async () => {
    const svc = await db.query<{ id: string }>(
      "insert into services (salon_id, name, price_cents) values ($1, $2, 3500) returning id",
      [salonId, `${tag} Gel Manicure`],
    );
    out.service = svc.rows[0].id;
    await db.query("insert into faqs (salon_id, question, answer) values ($1, $2, $3)", [
      salonId, `${tag} Do you take walk-ins?`, `${tag} Yes, subject to availability.`,
    ]);
    const cust = await db.query<{ id: string }>(
      "insert into customers (salon_id, wa_id, name) values ($1, $2, $3) returning id",
      [salonId, `4477${tag === "A" ? "1" : "2"}00000`, `${tag} customer`],
    );
    out.customer = cust.rows[0].id;
    const conv = await db.query<{ id: string }>(
      "insert into conversations (salon_id, customer_id, last_message_at) values ($1, $2, now()) returning id",
      [salonId, out.customer],
    );
    out.conversation = conv.rows[0].id;
    const msg = await db.query<{ id: string }>(
      `insert into messages (salon_id, conversation_id, direction, sender_type, wa_message_id, body)
       values ($1, $2, 'inbound', 'customer', $3, 'hello') returning id`,
      [salonId, out.conversation, `wamid.${tag}`],
    );
    out.message = msg.rows[0].id;
    const appt = await db.query<{ id: string }>(
      `insert into appointment_requests (salon_id, customer_id, conversation_id, customer_name,
         whatsapp_number, service_name, preferred_date, preferred_time)
       values ($1, $2, $3, 'Jo', '447700000000', 'Gel', '2027-01-10', '14:00') returning id`,
      [salonId, out.customer, out.conversation],
    );
    out.appointment = appt.rows[0].id;
    const ho = await db.query<{ id: string }>(
      "insert into handoffs (salon_id, conversation_id, reason) values ($1, $2, 'complaint') returning id",
      [salonId, out.conversation],
    );
    out.handoff = ho.rows[0].id;
    await db.query(
      "insert into whatsapp_accounts (salon_id, phone_number_id, access_token_encrypted) values ($1, $2, 'v1:secret')",
      [salonId, `pn-${tag}`],
    );
  });
  return out;
}

beforeAll(async () => {
  db = await createTestDb();
  A = await createSalonWithOwner(db, "Salon A");
  B = await createSalonWithOwner(db, "Salon B");
  ids.A = JSON.stringify(await seedSalon(A.salonId, "A"));
  ids.B = JSON.stringify(await seedSalon(B.salonId, "B"));
});
afterAll(async () => { await db.close(); });

const idsOf = (k: "A" | "B") => JSON.parse(ids[k]) as Record<string, string>;
const asA = <T,>(fn: () => Promise<T>) => as(db, { kind: "user", id: A.userId }, fn);

describe("onboarding", () => {
  it("creates salon, owner membership and default settings", async () => {
    const r = await db.query("select role from salon_members where salon_id = $1 and user_id = $2", [A.salonId, A.userId]);
    expect(r.rows).toEqual([{ role: "owner" }]);
    const s = await db.query("select ai_enabled from salon_settings where salon_id = $1", [A.salonId]);
    expect(s.rows).toEqual([{ ai_enabled: true }]);
  });

  it("copies the owner's name onto their profile and creates the profile on signup", async () => {
    const r = await db.query<{ full_name: string }>("select full_name from users where id = $1", [A.userId]);
    expect(r.rows[0].full_name).toBe("Owner");
  });

  it("refuses a second salon for the same user", async () => {
    await expect(asA(() => db.query("select public.create_salon_with_owner('Another', 'hair', 'a', null, 'b', 'SW1A 1AA')"))).rejects.toThrow(/already belongs/);
  });

  it("refuses unauthenticated onboarding", async () => {
    await expect(as(db, { kind: "anon" }, () => db.query("select public.create_salon_with_owner('X', 'hair', 'a', null, 'b', 'SW1A 1AA')"))).rejects.toThrow();
  });

  it("enforces UK postcode and E.164 phone formats in the database", async () => {
    const u = await createUser(db, "fmt@example.com");
    const run = (pc: string, phone: string | null) => as(db, { kind: "user", id: u }, () =>
      db.query("select public.create_salon_with_owner('X', 'hair', 'a', null, 'b', $1, $2)", [pc, phone]));
    await expect(run("12345", null)).rejects.toThrow(/salons_postcode_format/);
    await expect(run("SW1A 1AA", "07912 345678")).rejects.toThrow(/salons_phone_uk_e164/);
    await expect(run("SW1A 1AA", "+12025550123")).rejects.toThrow(/salons_phone_uk_e164/);
    await expect(run("SW1A 1AA", "+447912345678")).resolves.toBeTruthy();
  });

  it("rejects an invalid category", async () => {
    const u = await createUser(db, "cat@example.com");
    await expect(as(db, { kind: "user", id: u }, () => db.query("select public.create_salon_with_owner('X', 'plumbing', 'a', null, 'b', 'SW1A 1AA')"))).rejects.toThrow(/check/i);
  });
});

describe("tenant isolation (Salon A user vs Salon B data)", () => {
  const tables = ["salons", "salon_settings", "customers", "conversations", "messages", "services", "faqs", "appointment_requests", "handoffs", "salon_members"];

  for (const table of tables) {
    it(`cannot read Salon B rows in ${table}`, async () => {
      const col = table === "salons" ? "id" : "salon_id";
      const r = await asA(() => db.query(`select 1 from ${table} where ${col} = $1`, [B.salonId]));
      expect(r.rows).toHaveLength(0);
    });
    it(`can read own rows in ${table}`, async () => {
      const col = table === "salons" ? "id" : "salon_id";
      const r = await asA(() => db.query(`select 1 from ${table} where ${col} = $1`, [A.salonId]));
      expect(r.rows.length).toBeGreaterThan(0);
    });
  }

  it("cannot read Salon B's whatsapp account status", async () => {
    const r = await asA(() => db.query("select id from whatsapp_accounts where salon_id = $1", [B.salonId]));
    expect(r.rows).toHaveLength(0);
  });

  it("cannot see Salon B owner's profile", async () => {
    const r = await asA(() => db.query("select id from users where id = $1", [B.userId]));
    expect(r.rows).toHaveLength(0);
  });

  it("cannot insert a service into Salon B", async () => {
    await expect(asA(() => db.query("insert into services (salon_id, name) values ($1, 'Evil')", [B.salonId]))).rejects.toThrow(/row-level security/);
  });

  it("cannot update or delete Salon B's service (0 rows affected)", async () => {
    const { service } = idsOf("B");
    // Live columns are no longer directly updatable by anyone (edits go through drafts); and the draft
    // column of another salon's row is invisible to RLS, so that update affects nothing either.
    await expect(asA(() => db.query("update services set name = 'pwned' where id = $1", [service]))).rejects.toThrow(/permission denied/);
    const upd = await asA(() => db.query("update services set draft = '{\"name\":\"pwned\"}'::jsonb where id = $1", [service]));
    expect(upd.affectedRows).toBe(0);
    const del = await asA(() => db.query("delete from services where id = $1", [service]));
    expect(del.affectedRows).toBe(0);
    const still = await db.query<{ name: string }>("select name from services where id = $1", [service]);
    expect(still.rows[0].name).toBe("B Gel Manicure");
  });

  it("cannot pause Salon B's conversation or change its appointment status", async () => {
    const { conversation, appointment, handoff } = idsOf("B");
    expect((await asA(() => db.query("update conversations set ai_paused = true where id = $1", [conversation]))).affectedRows).toBe(0);
    expect((await asA(() => db.query("update appointment_requests set status = 'CONFIRMED' where id = $1", [appointment]))).affectedRows).toBe(0);
    expect((await asA(() => db.query("update handoffs set status = 'resolved' where id = $1", [handoff]))).affectedRows).toBe(0);
  });

  it("cannot move its own service into Salon B by editing salon_id (column not grantable)", async () => {
    const { service } = idsOf("A");
    await expect(asA(() => db.query("update services set salon_id = $1 where id = $2", [B.salonId, service]))).rejects.toThrow(/permission denied/);
  });

  it("cannot add itself to Salon B's team", async () => {
    await expect(asA(() => db.query("insert into salon_members (salon_id, user_id, role) values ($1, $2, 'staff')", [B.salonId, A.userId]))).rejects.toThrow(/row-level security/);
  });

  it("dashboard_summary for Salon B returns zeros for a Salon A user", async () => {
    const r = await asA(() => db.query<{ s: Record<string, number> }>("select public.dashboard_summary($1) as s", [B.salonId]));
    expect(r.rows[0].s).toMatchObject({ total_enquiries: 0, pending_requests: 0, open_handoffs: 0 });
  });

  it("dashboard_summary for own salon counts rows", async () => {
    const r = await asA(() => db.query<{ s: Record<string, number> }>("select public.dashboard_summary($1) as s", [A.salonId]));
    expect(r.rows[0].s).toMatchObject({ total_enquiries: 1, pending_requests: 1, open_handoffs: 1 });
  });

  it("search_faqs is scoped to the requested salon and the caller's RLS", async () => {
    const own = await asA(() => db.query("select * from public.search_faqs($1, 'walk-ins')", [A.salonId]));
    expect(own.rows).toHaveLength(1);
    const foreign = await asA(() => db.query("select * from public.search_faqs($1, 'walk-ins')", [B.salonId]));
    expect(foreign.rows).toHaveLength(0);
  });
});

describe("credentials and server-only tables", () => {
  it("browser sessions can read WhatsApp connection status", async () => {
    const r = await asA(() => db.query("select phone_number_id, status from whatsapp_accounts where salon_id = $1", [A.salonId]));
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
    await expect(asA(() => db.query("insert into whatsapp_accounts (salon_id, phone_number_id, access_token_encrypted) values ($1, 'x', 'y')", [A.salonId]))).rejects.toThrow(/permission denied/);
  });

  it("webhook_events and jobs are invisible to browser sessions", async () => {
    await expect(asA(() => db.query("select * from webhook_events"))).rejects.toThrow(/permission denied/);
    await expect(asA(() => db.query("select * from jobs"))).rejects.toThrow(/permission denied/);
    await expect(asA(() => db.query("select * from public.claim_jobs(1)"))).rejects.toThrow(/permission denied/);
    await expect(asA(() => db.query("select public.purge_expired_data()"))).rejects.toThrow(/permission denied/);
  });

  it("browser sessions cannot forge messages, customers, requests or handoffs", async () => {
    const { conversation, customer } = idsOf("A");
    await expect(asA(() => db.query("insert into messages (salon_id, conversation_id, direction, sender_type, body) values ($1, $2, 'inbound', 'customer', 'x')", [A.salonId, conversation]))).rejects.toThrow(/permission denied/);
    await expect(asA(() => db.query("insert into customers (salon_id, wa_id) values ($1, '1')", [A.salonId]))).rejects.toThrow(/permission denied/);
    await expect(asA(() => db.query("insert into appointment_requests (salon_id, customer_id, customer_name, whatsapp_number, service_name, preferred_date, preferred_time) values ($1,$2,'x','1','x','2027-01-01','x')", [A.salonId, customer]))).rejects.toThrow(/permission denied/);
    await expect(asA(() => db.query("insert into handoffs (salon_id, conversation_id, reason) values ($1, $2, 'other')", [A.salonId, conversation]))).rejects.toThrow(/permission denied/);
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
  const tables = ["users", "salons", "salon_members", "salon_settings", "whatsapp_accounts", "customers", "conversations", "messages", "services", "faqs", "appointment_requests", "handoffs", "webhook_events", "jobs"];
  for (const t of tables) {
    it(`anon cannot select from ${t}`, async () => {
      await expect(as(db, { kind: "anon" }, () => db.query(`select * from ${t}`))).rejects.toThrow(/permission denied/);
    });
  }
});

describe("roles", () => {
  it("staff members can read the knowledge base but cannot edit it or settings", async () => {
    const staff = await createUser(db, "staff@example.com");
    await db.query("insert into salon_members (salon_id, user_id, role) values ($1, $2, 'staff')", [A.salonId, staff]);
    const asStaff = <T,>(fn: () => Promise<T>) => as(db, { kind: "user", id: staff }, fn);

    expect((await asStaff(() => db.query("select 1 from services where salon_id = $1", [A.salonId]))).rows.length).toBeGreaterThan(0);
    await expect(asStaff(() => db.query("insert into services (salon_id, name) values ($1, 'x')", [A.salonId]))).rejects.toThrow(/row-level security/);
    expect((await asStaff(() => db.query("update salon_settings set ai_enabled = false where salon_id = $1", [A.salonId]))).affectedRows).toBe(0);
    // ...but can pause conversations and update requests.
    const { conversation } = idsOf("A");
    expect((await asStaff(() => db.query("update conversations set ai_paused = true where id = $1", [conversation]))).affectedRows).toBe(1);
    await db.query("update conversations set ai_paused = false where id = $1", [conversation]);
  });

  it("only owners can manage the team, and nobody can mint a second owner", async () => {
    const newbie = await createUser(db, "newbie@example.com");
    const wannabeOwner = await createUser(db, "o2@example.com");
    const extraStaff = await createUser(db, "x@example.com");
    await asA(() => db.query("insert into salon_members (salon_id, user_id, role) values ($1, $2, 'admin')", [A.salonId, newbie]));
    await expect(asA(() => db.query("insert into salon_members (salon_id, user_id, role) values ($1, $2, 'owner')", [A.salonId, wannabeOwner]))).rejects.toThrow(/row-level security/);
    const asNewbie = <T,>(fn: () => Promise<T>) => as(db, { kind: "user", id: newbie }, fn);
    // admin can edit services but not manage members
    expect((await asNewbie(() => db.query("insert into services (salon_id, name) values ($1, 'Admin added')", [A.salonId]))).affectedRows).toBe(1);
    await expect(asNewbie(() => db.query("insert into salon_members (salon_id, user_id, role) values ($1, $2, 'staff')", [A.salonId, extraStaff]))).rejects.toThrow(/row-level security/);
    // owner row is untouchable even by the owner via the API
    expect((await asA(() => db.query("delete from salon_members where salon_id = $1 and user_id = $2", [A.salonId, A.userId]))).affectedRows).toBe(0);
  });
});

describe("deduplication constraints", () => {
  it("rejects a duplicate webhook event id", async () => {
    await db.query("insert into webhook_events (event_id, payload) values ('wamid.dup', '{}')");
    await expect(db.query("insert into webhook_events (event_id, payload) values ('wamid.dup', '{}')")).rejects.toThrow(/unique|duplicate/i);
  });

  it("rejects a duplicate wa_message_id within a salon", async () => {
    const { conversation } = idsOf("A");
    await expect(db.query(
      "insert into messages (salon_id, conversation_id, direction, sender_type, wa_message_id) values ($1, $2, 'inbound', 'customer', 'wamid.A')",
      [A.salonId, conversation])).rejects.toThrow(/unique|duplicate/i);
  });

  it("allows only one AI reply per inbound message", async () => {
    const { conversation, message } = idsOf("A");
    const ins = () => db.query(
      "insert into messages (salon_id, conversation_id, direction, sender_type, in_reply_to, body) values ($1, $2, 'outbound', 'ai', $3, 'hi')",
      [A.salonId, conversation, message]);
    await ins();
    await expect(ins()).rejects.toThrow(/unique|duplicate/i);
  });

  it("allows only one open handoff per conversation", async () => {
    const { conversation } = idsOf("A");
    await expect(db.query("insert into handoffs (salon_id, conversation_id, reason) values ($1, $2, 'other')", [A.salonId, conversation])).rejects.toThrow(/unique|duplicate/i);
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
  it("purges conversations older than the salon's retention window, keeps recent ones", async () => {
    const { conversation } = idsOf("B");
    await db.query("update salon_settings set data_retention_days = 30 where salon_id = $1", [B.salonId]);
    await db.query("update conversations set last_message_at = now() - interval '60 days' where id = $1", [conversation]);
    const r = await as(db, { kind: "service" }, () => db.query<{ r: { conversations: number } }>("select public.purge_expired_data() as r"));
    expect(r.rows[0].r.conversations).toBe(1);
    const left = await db.query("select 1 from conversations where salon_id = $1", [A.salonId]);
    expect(left.rows).toHaveLength(1);
  });
});
