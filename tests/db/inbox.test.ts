import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { randomUUID } from "node:crypto";
import { as, createMember, createPracticeWithOwner, createTestDb, type TestPractice } from "../helpers/pg";

/**
 * Unified inbox against the real migrations: channels, inbound email ingestion, delivery outcomes
 * (bounce / complaint), assignment, staff notes, templates, email accounts and assistant suggestions.
 * All data is synthetic.
 */
let db: PGlite;
let A: TestPractice; let B: TestPractice;
let manager: string; let dentist: string; let receptionist: string; let adminStaff: string;

const asUser = (id: string) => <T,>(fn: () => Promise<T>) => as(db, { kind: "user", id }, fn);
const svc = <T,>(fn: () => Promise<T>) => as(db, { kind: "service" }, fn);
const q = <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params: unknown[] = []) => db.query<T>(sql, params);

type EmailResult = { duplicate: boolean; patient_id: string; patient_created: boolean; conversation_id: string; message_id: string };
async function email(practice: string, from: string, over: Partial<{ name: string | null; subject: string; messageId: string; body: string }> = {}) {
  const messageId = over.messageId ?? `<${randomUUID()}@mail.example.com>`;
  const r = await svc(() => q<{ r: EmailResult }>(
    "select public.ingest_inbound_email($1,$2,$3,$4,$5,$6,$7,now(),$8::jsonb) as r",
    [practice, `evt-${randomUUID()}`, from, over.name === undefined ? "Synthetic Sender" : over.name, over.subject ?? "Question about an appointment", messageId, over.body ?? "Hello, can I book a check-up?", JSON.stringify({ from })]));
  return { ...r.rows[0].r, messageId };
}
async function whatsapp(practice: string, wa: string) {
  return (await svc(() => q<{ r: { patient_id: string; conversation_id: string } }>(
    "select public.ingest_inbound_message($1,$2,$3,'WA Name',$4,'text','Hi',now(),'{}'::jsonb) as r", [practice, `evt-${randomUUID()}`, wa, `wamid.${randomUUID()}`]))).rows[0].r;
}
/** An outbound email message sitting in a conversation, as the sender would leave it. */
async function outbound(practice: string, conversation: string, status = "sent") {
  const id = `<${randomUUID()}@out.example.com>`;
  await svc(() => q("insert into messages (practice_id, conversation_id, direction, sender_type, email_message_id, message_type, body, status) values ($1,$2,'outbound','staff',$3,'email','Reply',$4)", [practice, conversation, id, status]));
  return id;
}
const emailStatus = (practice: string, id: string, status: string, recipient: string | null = null, err: string | null = null) =>
  svc(async () => (await q<{ r: { duplicate: boolean; updated: number } }>("select public.record_email_status($1,$2,$3,$4,$5,'{}'::jsonb) as r", [practice, id, status, recipient, err])).rows[0].r);

beforeAll(async () => {
  db = await createTestDb();
  A = await createPracticeWithOwner(db, "Elm Street Dental");
  B = await createPracticeWithOwner(db, "Riverside Dental Care");
  const ctx = { practiceId: A.practiceId, managerUserId: A.userId };
  manager = await createMember(db, ctx, "practice_manager");
  dentist = await createMember(db, ctx, "dentist");
  receptionist = await createMember(db, ctx, "receptionist");
  adminStaff = await createMember(db, ctx, "admin_staff");
});
afterAll(async () => { await db.close(); });

describe("one conversation per patient per channel", () => {
  it("a patient reached by WhatsApp and by email gets two separate threads, each reused", async () => {
    const e = await email(A.practiceId, "pat.channels@example.com");
    const again = await email(A.practiceId, "pat.channels@example.com");
    expect(again.conversation_id).toBe(e.conversation_id);
    expect(again.patient_id).toBe(e.patient_id);
    const wa = await svc(() => q<{ r: { conversation_id: string } }>("select public.ingest_inbound_message($1,$2,'447700901500','WA',$3,'text','Hi',now(),'{}'::jsonb) as r", [A.practiceId, `evt-${randomUUID()}`, `wamid.${randomUUID()}`]));
    // link the WhatsApp number to the same patient via a phone contact, then message again
    await svc(() => q("insert into patient_contacts (practice_id, patient_id, kind, value, source) values ($1,$2,'mobile','+447700901501','manual')", [A.practiceId, e.patient_id]));
    const wa2 = await whatsapp(A.practiceId, "447700901501");
    expect(wa2.patient_id).toBe(e.patient_id);
    expect(wa2.conversation_id).not.toBe(e.conversation_id);
    const channels = (await q<{ channel: string }>("select channel from conversations where patient_id = $1 order by channel", [e.patient_id])).rows.map((r) => r.channel);
    expect(channels).toEqual(["email", "whatsapp"]);
    expect(wa.rows[0].r.conversation_id).toBeTruthy();
  });

  it("the database refuses a second conversation for the same patient and channel", async () => {
    const e = await email(A.practiceId, "pat.unique@example.com");
    await expect(svc(() => q("insert into conversations (practice_id, patient_id, channel) values ($1,$2,'email')", [A.practiceId, e.patient_id]))).rejects.toThrow(/conversations_one_per_patient_channel/);
  });
});

describe("inbound email", () => {
  it("creates an enquiry patient, an email contact and an enquiry; later mail from the same address creates nothing new", async () => {
    const first = await email(A.practiceId, "New.Person@Example.com", { name: "New Person", subject: "Teeth whitening prices" });
    expect(first).toMatchObject({ duplicate: false, patient_created: true });
    const p = (await q<{ status: string; source: string; name: string }>("select status, source, name from patients where id = $1", [first.patient_id])).rows[0];
    expect(p).toEqual({ status: "enquiry", source: "email", name: "New Person" });
    expect((await q<{ normalised_value: string; source: string }>("select normalised_value, source from patient_contacts where patient_id = $1", [first.patient_id])).rows).toEqual([{ normalised_value: "new.person@example.com", source: "email" }]);
    expect((await q("select 1 from leads where patient_id = $1 and source = 'email'", [first.patient_id])).rows).toHaveLength(1);
    const conv = (await q<{ channel: string; subject: string; unread_count: number }>("select channel, subject, unread_count from conversations where id = $1", [first.conversation_id])).rows[0];
    expect(conv).toEqual({ channel: "email", subject: "Teeth whitening prices", unread_count: 1 });
    const second = await email(A.practiceId, "new.person@example.com", { subject: "Another subject" });
    expect(second.patient_id).toBe(first.patient_id);
    expect(second.patient_created).toBe(false);
    expect((await q<{ subject: string; unread_count: number }>("select subject, unread_count from conversations where id = $1", [first.conversation_id])).rows[0]).toEqual({ subject: "Teeth whitening prices", unread_count: 2 });
    expect((await q("select 1 from leads where patient_id = $1", [first.patient_id])).rows).toHaveLength(1);
  });

  it("attaches to the ONE existing patient with that email, never guesses when two share it", async () => {
    const known = (await svc(() => q<{ r: { patient_id: string } }>("select public.upsert_patient_from_payload($1,$2::jsonb) as r", [A.practiceId, JSON.stringify({ first_name: "Sam", last_name: "Known", email: "sam.known@example.com" })]))).rows[0].r.patient_id;
    const m = await email(A.practiceId, "sam.known@example.com");
    expect(m.patient_id).toBe(known);
    expect(m.patient_created).toBe(false);
    const a = (await svc(() => q<{ r: { patient_id: string } }>("select public.upsert_patient_from_payload($1,$2::jsonb) as r", [A.practiceId, JSON.stringify({ first_name: "Tina", last_name: "Family", email: "family@example.com" })]))).rows[0].r.patient_id;
    const b = (await svc(() => q<{ r: { patient_id: string } }>("select public.upsert_patient_from_payload($1,$2::jsonb) as r", [A.practiceId, JSON.stringify({ first_name: "Tom", last_name: "Family", email: "family@example.com" })]))).rows[0].r.patient_id;
    const shared = await email(A.practiceId, "family@example.com");
    expect([a, b]).not.toContain(shared.patient_id);
    expect(shared.patient_created).toBe(true);
  });

  it("is practice-scoped: the same address at another practice is a different patient", async () => {
    const inA = await email(A.practiceId, "cross.practice@example.com");
    const inB = await email(B.practiceId, "cross.practice@example.com");
    expect(inB.patient_id).not.toBe(inA.patient_id);
    expect((await q<{ practice_id: string }>("select practice_id from patients where id = $1", [inB.patient_id])).rows[0].practice_id).toBe(B.practiceId);
  });

  it("deduplicates by event and by email message id, and rejects bad input", async () => {
    const eventId = `evt-${randomUUID()}`;
    const call = (msg: string, event = eventId) => svc(async () => (await q<{ r: { duplicate: boolean } }>("select public.ingest_inbound_email($1,$2,'dup@example.com','D','s',$3,'x',now(),'{}'::jsonb) as r", [A.practiceId, event, msg])).rows[0].r);
    expect((await call("<one@x>")).duplicate).toBe(false);
    expect((await call("<one@x>")).duplicate).toBe(true);                               // same event
    expect((await call("<one@x>", `evt-${randomUUID()}`)).duplicate).toBe(true);          // new event, same message id
    await expect(svc(() => q("select public.ingest_inbound_email($1,'e1','not-an-email','x','s','<m@x>','b',now(),'{}')", [A.practiceId]))).rejects.toThrow(/invalid sender/);
    await expect(svc(() => q("select public.ingest_inbound_email($1,'e2','ok@example.com','x','s','','b',now(),'{}')", [A.practiceId]))).rejects.toThrow(/message id/);
  });

  it("clears an invalid mark when the patient writes to us from that address", async () => {
    const m = await email(A.practiceId, "bounced.then.writes@example.com");
    await svc(() => q("update patient_contacts set invalid_at = now(), invalid_reason = 'bounced' where patient_id = $1", [m.patient_id]));
    await email(A.practiceId, "bounced.then.writes@example.com");
    expect((await q<{ invalid_at: string | null }>("select invalid_at from patient_contacts where patient_id = $1", [m.patient_id])).rows[0].invalid_at).toBeNull();
  });

  it("only the server can ingest: signed-in users and anonymous callers are refused", async () => {
    for (const actor of [asUser(A.userId), (fn: () => Promise<unknown>) => as(db, { kind: "anon" }, fn)]) {
      await expect(actor(() => q("select public.ingest_inbound_email($1,'e','a@b.co','x','s','<m@x>','b',now(),'{}')", [A.practiceId]))).rejects.toThrow(/permission denied/);
      await expect(actor(() => q("select public.record_email_status($1,'<m@x>','bounced',null,null,'{}')", [A.practiceId]))).rejects.toThrow(/permission denied/);
    }
  });
});

describe("delivery outcomes", () => {
  it("delivered moves forward only; bounced marks the address invalid; events are idempotent", async () => {
    const m = await email(A.practiceId, "delivery.test@example.com");
    const id = await outbound(A.practiceId, m.conversation_id);
    expect(await emailStatus(A.practiceId, id, "delivered")).toMatchObject({ duplicate: false, updated: 1 });
    expect(await emailStatus(A.practiceId, id, "delivered")).toMatchObject({ duplicate: true });
    expect((await q<{ status: string }>("select status from messages where email_message_id = $1", [id])).rows[0].status).toBe("delivered");

    const id2 = await outbound(A.practiceId, m.conversation_id);
    await emailStatus(A.practiceId, id2, "bounced", "Delivery.Test@example.com", "mailbox full");
    expect((await q<{ status: string; error: string }>("select status, error from messages where email_message_id = $1", [id2])).rows[0]).toEqual({ status: "bounced", error: "mailbox full" });
    const c = (await q<{ invalid_at: string | null; invalid_reason: string }>("select invalid_at, invalid_reason from patient_contacts where patient_id = $1 and kind = 'email'", [m.patient_id])).rows[0];
    expect(c.invalid_at).not.toBeNull();
    expect(c.invalid_reason).toBe("mailbox full");
  });

  it("a later 'delivered' cannot overwrite a bounce; unknown statuses and unknown messages do nothing", async () => {
    const m = await email(A.practiceId, "terminal.state@example.com");
    const id = await outbound(A.practiceId, m.conversation_id);
    await emailStatus(A.practiceId, id, "bounced", "terminal.state@example.com", "no such user");
    expect((await emailStatus(A.practiceId, id, "delivered")).updated).toBe(0);
    expect((await q<{ status: string }>("select status from messages where email_message_id = $1", [id])).rows[0].status).toBe("bounced");
    expect(await emailStatus(A.practiceId, id, "opened")).toMatchObject({ ignored: true });
    expect((await emailStatus(A.practiceId, "<nope@x>", "delivered")).updated).toBe(0);
  });

  it("a spam complaint withdraws email consent (including service messages) and raises a high-priority task", async () => {
    const m = await email(A.practiceId, "complainer@example.com");
    const id = await outbound(A.practiceId, m.conversation_id);
    await emailStatus(A.practiceId, id, "complained", "complainer@example.com");
    const purposes = (await q<{ purpose: string; channel: string; status: string }>("select purpose, channel, status from consent_records where patient_id = $1 order by purpose", [m.patient_id])).rows;
    expect(purposes).toEqual([
      { purpose: "marketing", channel: "email", status: "withdrawn" }, { purpose: "recall", channel: "email", status: "withdrawn" }, { purpose: "reminders", channel: "email", status: "withdrawn" },
      { purpose: "service_messages", channel: "email", status: "withdrawn" },
    ]);
    expect((await q<{ priority: string }>("select priority from follow_up_tasks where patient_id = $1", [m.patient_id])).rows).toEqual([{ priority: "high" }]);
    expect((await svc(async () => (await q<{ s: string }>("select public.consent_status($1,'marketing','email') as s", [m.patient_id])).rows[0].s))).toBe("withdrawn");
    await emailStatus(A.practiceId, id, "complained", "complainer@example.com");          // replay: nothing doubles
    expect((await q("select 1 from consent_records where patient_id = $1", [m.patient_id])).rows).toHaveLength(4);
  });
});

describe("assignment", () => {
  let conv: string;
  beforeAll(async () => { conv = (await email(A.practiceId, "assign.me@example.com")).conversation_id; });
  const assign = (user: string, id: string | null, c = conv) => asUser(user)(() => q("select public.assign_conversation($1,$2)", [c, id]));

  it("receptionists, managers and owners assign to people who work in the practice; unassign with null", async () => {
    await expect(assign(receptionist, manager)).resolves.toBeTruthy();
    expect((await q<{ assigned_to: string; assigned_at: string }>("select assigned_to, assigned_at from conversations where id = $1", [conv])).rows[0]).toMatchObject({ assigned_to: manager });
    await expect(assign(manager, A.userId)).resolves.toBeTruthy();                        // an organisation owner counts
    await expect(assign(manager, null)).resolves.toBeTruthy();
    expect((await q<{ assigned_to: string | null }>("select assigned_to from conversations where id = $1", [conv])).rows[0].assigned_to).toBeNull();
  });

  it("refuses people from another practice, and callers without conversations.manage", async () => {
    await expect(assign(manager, B.userId)).rejects.toThrow(/no access to this practice/);
    for (const u of [dentist, adminStaff, B.userId]) await expect(assign(u, manager), u).rejects.toThrow(/no permission/);
  });

  it("assignment is audited, and users cannot write assigned_to directly", async () => {
    await assign(manager, receptionist);
    expect((await q("select 1 from audit_logs where action = 'conversation.assign' and entity_id = $1", [conv])).rows.length).toBeGreaterThan(0);
    await expect(asUser(manager)(() => q("update conversations set assigned_to = $2 where id = $1", [conv, manager]))).rejects.toThrow(/permission denied/);
  });
});

describe("staff notes", () => {
  it("those who can reply add notes; everyone with conversations.view reads them; notes are append-only and tenant-isolated", async () => {
    const { conversation_id } = await email(A.practiceId, "notes@example.com");
    const add = (user: string, body = "Called back, left voicemail") => asUser(user)(() => q("insert into conversation_notes (practice_id, conversation_id, body) values ($1,$2,$3) returning created_by", [A.practiceId, conversation_id, body]));
    expect((await add(receptionist)).rows[0]).toEqual({ created_by: receptionist });
    await expect(add(manager)).resolves.toBeTruthy();
    for (const u of [dentist, adminStaff]) await expect(add(u)).rejects.toThrow(/row-level security/);
    for (const u of [dentist, adminStaff, receptionist]) expect((await asUser(u)(() => q("select 1 from conversation_notes where conversation_id = $1", [conversation_id]))).rows, u).toHaveLength(2);
    expect((await asUser(B.userId)(() => q("select 1 from conversation_notes where conversation_id = $1", [conversation_id]))).rows).toHaveLength(0);
    await expect(asUser(receptionist)(() => q("update conversation_notes set body = 'x'"))).rejects.toThrow(/permission denied/);
    await expect(asUser(receptionist)(() => q("delete from conversation_notes"))).rejects.toThrow(/permission denied/);
    await expect(add(receptionist, "   ")).rejects.toThrow(/check/i);
    await expect(asUser(receptionist)(() => q("insert into conversation_notes (practice_id, conversation_id, body) values ($1,$2,'x')", [B.practiceId, conversation_id]))).rejects.toThrow(/row-level security/);
  });
});

describe("message templates", () => {
  const add = (user: string, f: Record<string, unknown> = {}) => {
    const o = { practice_id: A.practiceId, name: `Template ${randomUUID().slice(0, 6)}`, body: "Hello {{first_name}}, thanks for getting in touch.", ...f };
    const cols = Object.keys(o);
    return asUser(user)(async () => (await q<{ id: string }>(`insert into message_templates (${cols.join(",")}) values (${cols.map((_, i) => `$${i + 1}`).join(",")}) returning id`, Object.values(o))).rows[0].id);
  };

  it("managers and owners manage templates; everyone who can see conversations can read them", async () => {
    const id = await add(manager, { name: "Welcome", channel: "email", subject: "Welcome to Elm Street Dental" });
    for (const u of [dentist, receptionist, adminStaff, A.userId]) expect((await asUser(u)(() => q("select 1 from message_templates where id = $1", [id]))).rows, u).toHaveLength(1);
    for (const u of [dentist, receptionist, adminStaff]) await expect(add(u)).rejects.toThrow(/row-level security/);
    expect((await asUser(receptionist)(() => q("update message_templates set body = 'x' where id = $1", [id]))).affectedRows).toBe(0);
    expect((await asUser(manager)(() => q("update message_templates set body = 'Updated' where id = $1", [id]))).affectedRows).toBe(1);
    expect((await q<{ created_by: string; updated_by: string }>("select created_by, updated_by from message_templates where id = $1", [id])).rows[0]).toEqual({ created_by: manager, updated_by: manager });
    expect((await asUser(B.userId)(() => q("select 1 from message_templates where id = $1", [id]))).rows).toHaveLength(0);
  });

  it("validates names (unique per practice, case-insensitive), channels, categories and WhatsApp template names", async () => {
    await add(manager, { name: "Unique Name" });
    await expect(add(manager, { name: "UNIQUE NAME" })).rejects.toThrow(/message_templates_name/);
    await expect(add(manager, { channel: "sms" })).rejects.toThrow(/check/i);
    await expect(add(manager, { category: "spam" })).rejects.toThrow(/check/i);
    await expect(add(manager, { whatsapp_template_name: "Bad Name!" })).rejects.toThrow(/check/i);
    await expect(add(manager, { body: "" })).rejects.toThrow(/check/i);
    await expect(add(manager, { practice_id: B.practiceId })).rejects.toThrow(/row-level security/);
    // approval status is not user-writable
    await expect(asUser(manager)(() => q("update message_templates set whatsapp_status = 'approved'"))).rejects.toThrow(/permission denied/);
  });
});

describe("email accounts", () => {
  const add = (user: string, practice = A.practiceId, from = "reception@elmstreetdental.example") =>
    asUser(user)(() => q<{ id: string }>("insert into email_accounts (practice_id, from_name, from_email) values ($1,'Elm Street Dental',$2) returning id", [practice, from]));

  it("only integrations.manage configures it; the server-owned fields are not writable", async () => {
    for (const u of [dentist, receptionist, adminStaff]) await expect(add(u)).rejects.toThrow(/row-level security/);
    await expect(add(B.userId)).rejects.toThrow(/row-level security/);
    await expect(add(manager)).resolves.toBeTruthy();
    await expect(add(manager)).rejects.toThrow(/unique|duplicate/i);                       // one per practice
    const row = (await q<{ domain_status: string; status: string; inbound_token: string }>("select domain_status, status, inbound_token from email_accounts where practice_id = $1", [A.practiceId])).rows[0];
    expect(row).toMatchObject({ domain_status: "unverified", status: "pending" });
    expect(row.inbound_token).toMatch(/^[0-9a-f]{32}$/);
    for (const col of ["domain_status = 'verified'", "status = 'connected'", "inbound_token = 'x'", "last_error = 'x'"]) {
      await expect(asUser(manager)(() => q(`update email_accounts set ${col}`)), col).rejects.toThrow(/permission denied/);
    }
  });

  it("changing the sending address resets verification; members can read, others cannot", async () => {
    await svc(() => q("update email_accounts set domain_status = 'verified', status = 'connected' where practice_id = $1", [A.practiceId]));
    await asUser(manager)(() => q("update email_accounts set from_email = 'new@elmstreetdental.example' where practice_id = $1", [A.practiceId]));
    expect((await q("select domain_status, status from email_accounts where practice_id = $1", [A.practiceId])).rows[0]).toEqual({ domain_status: "unverified", status: "pending" });
    await asUser(manager)(() => q("update email_accounts set from_name = 'Renamed' where practice_id = $1", [A.practiceId]));
    for (const u of [dentist, receptionist, adminStaff]) expect((await asUser(u)(() => q("select 1 from email_accounts where practice_id = $1", [A.practiceId]))).rows, u).toHaveLength(1);
    expect((await asUser(B.userId)(() => q("select 1 from email_accounts where practice_id = $1", [A.practiceId]))).rows).toHaveLength(0);
    await expect(asUser(manager)(() => q("insert into email_accounts (practice_id, from_name, from_email) values ($1,'x','not-an-email')", [B.practiceId]))).rejects.toThrow(/row-level security|check/i);
  });
});

describe("assistant suggestions", () => {
  it("are written by the server, read by staff, resolved by people who can reply, one per inbound message", async () => {
    const m = await email(A.practiceId, "suggest@example.com");
    const make = () => svc(async () => (await q<{ id: string }>("insert into message_suggestions (practice_id, conversation_id, in_reply_to, body, meta) values ($1,$2,$3,'Thanks for your email; the team will confirm a time.','{\"intent\":\"appointment_request\"}') returning id", [A.practiceId, m.conversation_id, m.message_id])).rows[0].id);
    const id = await make();
    await expect(make()).rejects.toThrow(/unique|duplicate/i);
    await expect(asUser(receptionist)(() => q("insert into message_suggestions (practice_id, conversation_id, in_reply_to, body) values ($1,$2,$3,'x')", [A.practiceId, m.conversation_id, m.message_id]))).rejects.toThrow(/permission denied/);
    for (const u of [dentist, receptionist, adminStaff, manager]) expect((await asUser(u)(() => q("select 1 from message_suggestions where id = $1", [id]))).rows, u).toHaveLength(1);
    expect((await asUser(B.userId)(() => q("select 1 from message_suggestions where id = $1", [id]))).rows).toHaveLength(0);
    for (const u of [dentist, adminStaff, B.userId]) await expect(asUser(u)(() => q("select public.resolve_message_suggestion($1,'used')", [id])), u).rejects.toThrow(/no permission/);
    await expect(asUser(receptionist)(() => q("select public.resolve_message_suggestion($1,'sent')", [id]))).rejects.toThrow(/invalid status/);
    await asUser(receptionist)(() => q("select public.resolve_message_suggestion($1,'used')", [id]));
    expect((await q<{ status: string; resolved_by: string }>("select status, resolved_by from message_suggestions where id = $1", [id])).rows[0]).toEqual({ status: "used", resolved_by: receptionist });
    await expect(asUser(receptionist)(() => q("select public.resolve_message_suggestion($1,'dismissed')", [id]))).rejects.toThrow(/not found/);   // already resolved
    await expect(asUser(manager)(() => q("update message_suggestions set body = 'tampered'"))).rejects.toThrow(/permission denied/);
  });
});

describe("tenant isolation and anonymous access", () => {
  it("another practice sees none of these tables' rows, and anonymous users see nothing", async () => {
    for (const t of ["conversation_notes", "message_templates", "email_accounts", "message_suggestions"]) {
      expect((await asUser(B.userId)(() => q(`select 1 from ${t} where practice_id = $1`, [A.practiceId]))).rows, t).toHaveLength(0);
      await expect(as(db, { kind: "anon" }, () => q(`select * from ${t}`)), t).rejects.toThrow(/permission denied/);
    }
    await expect(as(db, { kind: "anon" }, () => q("select public.assign_conversation($1,null)", [randomUUID()]))).rejects.toThrow(/permission denied/);
  });
});

describe("the assistant never sends email by itself", () => {
  it("apply_ai_decision as a suggestion saves a draft, queues NO message and no send job, yet still raises handovers and appointment tasks", async () => {
    const m = await email(A.practiceId, "assistant.email@example.com", { body: "My tooth hurts" });
    const apply = () => svc(async () => (await q<{ r: { duplicate: boolean; suggestion_id: string | null; message_id: string | null; handoff_id: string | null } }>(
      "select public.apply_ai_decision($1,$2,$3,$4,'{\"intent\":\"clinical\"}'::jsonb,null,'clinical_concern','x',null,true,true) as r",
      [A.practiceId, m.conversation_id, m.message_id, "Thanks for letting us know; the team will contact you."])).rows[0].r);
    const first = await apply();
    expect(first.duplicate).toBe(false);
    expect(first.suggestion_id).toBeTruthy();
    expect(first.message_id).toBeNull();
    expect(first.handoff_id).toBeTruthy();
    expect((await q("select 1 from messages where conversation_id = $1 and direction = 'outbound'", [m.conversation_id])).rows).toHaveLength(0);
    expect((await q("select 1 from jobs where type = 'send_message' and practice_id = $1 and payload->>'conversation_id' = $2", [A.practiceId, m.conversation_id])).rows).toHaveLength(0);
    expect((await q<{ body: string; status: string; meta: { intent: string } }>("select body, status, meta from message_suggestions where conversation_id = $1", [m.conversation_id])).rows)
      .toEqual([{ body: "Thanks for letting us know; the team will contact you.", status: "pending", meta: { intent: "clinical" } }]);
    expect((await q<{ title: string }>("select title from follow_up_tasks where patient_id = $1", [m.patient_id])).rows).toEqual([{ title: "Reply to patient: clinical concern" }]);
    expect((await q<{ ai_paused: boolean }>("select ai_paused from conversations where id = $1", [m.conversation_id])).rows[0].ai_paused).toBe(true);
    const again = await apply();
    expect(again.duplicate).toBe(true);
    expect((await q("select 1 from message_suggestions where conversation_id = $1", [m.conversation_id])).rows).toHaveLength(1);
  });

  it("the same call for WhatsApp (not a suggestion) still queues the reply as before", async () => {
    const w = await whatsapp(A.practiceId, "447700901777");
    const msg = (await q<{ id: string }>("select id from messages where conversation_id = $1 and direction = 'inbound'", [w.conversation_id])).rows[0].id;
    const r = await svc(async () => (await q<{ r: { message_id: string | null; suggestion_id: string | null } }>(
      "select public.apply_ai_decision($1,$2,$3,'Our opening hours are 9 to 5','{}'::jsonb,null,null,null,null) as r", [A.practiceId, w.conversation_id, msg])).rows[0].r);
    expect(r.message_id).toBeTruthy();
    expect(r.suggestion_id).toBeNull();
    expect((await q("select 1 from message_suggestions where conversation_id = $1", [w.conversation_id])).rows).toHaveLength(0);
  });
});
