import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { randomUUID } from "node:crypto";
import { as, createMember, createPracticeWithOwner, createTestDb, type TestPractice } from "../helpers/pg";

/** Appointment book, double-booking guard, reminders and their consent rules. All data is synthetic. */
let db: PGlite;
let A: TestPractice; let B: TestPractice;
let manager: string; let receptionist: string; let dentist: string;
let dr: string; let hyg: string;

const asUser = (id: string) => <T,>(fn: () => Promise<T>) => as(db, { kind: "user", id }, fn);
const svc = <T,>(fn: () => Promise<T>) => as(db, { kind: "service" }, fn);
const q = <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params: unknown[] = []) => db.query<T>(sql, params);

async function patient(practice: string, email: string) {
  return (await svc(() => q<{ r: { patient_id: string; conversation_id: string } }>(
    "select public.ingest_inbound_email($1,$2,$3,'Pat Synthetic','Hi',$4,'Hello',now(),'{}'::jsonb) as r", [practice, `evt-${randomUUID()}`, email, `<${randomUUID()}@x>`]))).rows[0].r;
}
const inDays = (d: number, hour = 10) => { const t = new Date(Date.now() + d * 864e5); t.setUTCHours(hour, 0, 0, 0); return t; };
const book = (user: string, p: TestPractice, patientId: string, start: Date, mins = 30, over: Record<string, unknown> = {}) =>
  asUser(user)(async () => (await q<{ id: string }>(
    "insert into appointments (practice_id, location_id, patient_id, practitioner_id, appointment_type, starts_at, ends_at) values ($1,$2,$3,$4,'check_up',$5,$6) returning id",
    [p.practiceId, over.location ?? p.locationId, patientId, over.practitioner === undefined ? dr : over.practitioner, start.toISOString(), new Date(start.getTime() + mins * 60000).toISOString()])).rows[0].id);
const reminder = (appt: string) => q<{ id: string; status: string; skip_reason: string | null; due_at: string }>("select id, status, skip_reason, due_at from appointment_reminders where appointment_id = $1 order by created_at", [appt]);

beforeAll(async () => {
  db = await createTestDb();
  A = await createPracticeWithOwner(db, "Elm Street Dental");
  B = await createPracticeWithOwner(db, "Riverside Dental Care");
  const ctx = { practiceId: A.practiceId, managerUserId: A.userId };
  manager = await createMember(db, ctx, "practice_manager");
  receptionist = await createMember(db, ctx, "receptionist");
  dentist = await createMember(db, ctx, "dentist");
  dr = (await asUser(manager)(() => q<{ id: string }>("insert into practitioners (practice_id, display_name, kind) values ($1,'Dr Synthetic','dentist') returning id", [A.practiceId]))).rows[0].id;
  hyg = (await asUser(manager)(() => q<{ id: string }>("insert into practitioners (practice_id, display_name, kind) values ($1,'Hygienist Synthetic','hygienist') returning id", [A.practiceId]))).rows[0].id;
});
afterAll(async () => { await db.close(); });

describe("permissions and tenancy", () => {
  it("managers set up practitioners; receptionists book appointments but cannot add practitioners; dentists only view", async () => {
    await expect(asUser(receptionist)(() => q("insert into practitioners (practice_id, display_name) values ($1,'X')", [A.practiceId]))).rejects.toThrow();
    const p = await patient(A.practiceId, "perm.one@example.com");
    const id = await book(receptionist, A, p.patient_id, inDays(5));
    expect(id).toBeTruthy();
    await expect(book(dentist, A, p.patient_id, inDays(6))).rejects.toThrow();
    expect((await asUser(dentist)(() => q("select id from appointments where id = $1", [id]))).rows).toHaveLength(1);
  });

  it("another practice cannot see or book into this one, and cannot attach foreign patients or practitioners", async () => {
    const p = await patient(A.practiceId, "perm.two@example.com");
    const id = await book(manager, A, p.patient_id, inDays(5, 12));
    expect((await asUser(B.userId)(() => q("select id from appointments where id = $1", [id]))).rows).toHaveLength(0);
    expect((await asUser(B.userId)(() => q("select id from practitioners"))).rows).toHaveLength(0);
    await expect(book(B.userId, B, p.patient_id, inDays(5))).rejects.toThrow();           // patient of practice A
    const pb = await patient(B.practiceId, "perm.b@example.com");
    await expect(book(B.userId, B, pb.patient_id, inDays(5), 30, { practitioner: dr })).rejects.toThrow();   // practitioner of practice A
  });

  it("appointments cannot be deleted by users, and cannot be moved to another patient", async () => {
    const p = await patient(A.practiceId, "perm.three@example.com");
    const other = await patient(A.practiceId, "perm.three.other@example.com");
    const id = await book(manager, A, p.patient_id, inDays(7));
    const del = await asUser(manager)(() => q("delete from appointments where id = $1", [id])).catch(() => null);
    expect(del === null || del.affectedRows === 0).toBe(true);
    expect((await q("select 1 from appointments where id = $1", [id])).rows).toHaveLength(1);
    await expect(asUser(manager)(() => q("update appointments set patient_id = $2 where id = $1", [id, other.patient_id]))).rejects.toThrow();
  });
});

describe("double booking", () => {
  it("refuses an overlapping appointment for the same practitioner, allows back-to-back and other practitioners", async () => {
    const p = await patient(A.practiceId, "dbl.one@example.com");
    const start = inDays(10, 9);
    await book(manager, A, p.patient_id, start, 30);
    await expect(book(manager, A, p.patient_id, new Date(start.getTime() + 15 * 60000), 30)).rejects.toThrow(/already has an appointment/);
    await expect(book(manager, A, p.patient_id, new Date(start.getTime() - 15 * 60000), 30)).rejects.toThrow(/already has an appointment/);
    await book(manager, A, p.patient_id, new Date(start.getTime() + 30 * 60000), 30);            // back to back
    await book(manager, A, p.patient_id, start, 30, { practitioner: hyg });                      // another diary
    await book(manager, A, p.patient_id, start, 30, { practitioner: null });                     // unassigned
  });

  it("a cancelled appointment frees the slot; rescheduling into a taken slot is refused", async () => {
    const p = await patient(A.practiceId, "dbl.two@example.com");
    const start = inDays(11, 9);
    const first = await book(manager, A, p.patient_id, start);
    await asUser(manager)(() => q("update appointments set status = 'cancelled' where id = $1", [first]));
    const second = await book(manager, A, p.patient_id, start);
    await expect(asUser(manager)(() => q("update appointments set status = 'scheduled' where id = $1", [first]))).rejects.toThrow(/already has an appointment/);
    const third = await book(manager, A, p.patient_id, inDays(11, 14));
    await expect(asUser(manager)(() => q("update appointments set starts_at = $2, ends_at = $3 where id = $1", [third, start.toISOString(), new Date(start.getTime() + 1800000).toISOString()]))).rejects.toThrow(/already has an appointment/);
    expect(second).toBeTruthy();
  });

  it("rejects an end before the start, absurd lengths, and an inactive practitioner", async () => {
    const p = await patient(A.practiceId, "dbl.three@example.com");
    await expect(asUser(manager)(() => q("insert into appointments (practice_id, location_id, patient_id, starts_at, ends_at) values ($1,$2,$3,now() + interval '3 days', now() + interval '3 days' - interval '1 hour')", [A.practiceId, A.locationId, p.patient_id]))).rejects.toThrow();
    await expect(book(manager, A, p.patient_id, inDays(12), 9 * 60)).rejects.toThrow();
    const off = (await asUser(manager)(() => q<{ id: string }>("insert into practitioners (practice_id, display_name, is_active) values ($1,'Left','false') returning id", [A.practiceId]))).rows[0].id;
    await expect(book(manager, A, p.patient_id, inDays(12), 30, { practitioner: off })).rejects.toThrow(/not available/);
  });

  it("concurrent identical bookings cannot both succeed", async () => {
    const p = await patient(A.practiceId, "dbl.race@example.com");
    const start = inDays(13, 9);
    const results = await Promise.allSettled([book(manager, A, p.patient_id, start), book(manager, A, p.patient_id, start)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  });
});

describe("appointment requests and follow-up", () => {
  it("booking from a request confirms it; a request of another patient is refused", async () => {
    const p = await patient(A.practiceId, "req.one@example.com");
    const other = await patient(A.practiceId, "req.other@example.com");
    const reqId = (await svc(() => q<{ id: string }>("insert into appointment_requests (practice_id, patient_id, customer_name, whatsapp_number, service_name, preferred_date, preferred_time) values ($1,$2,'Pat','447700900001','Check-up', current_date + 5, 'morning') returning id", [A.practiceId, p.patient_id]))).rows[0].id;
    await expect(asUser(manager)(() => q("insert into appointments (practice_id, location_id, patient_id, starts_at, ends_at, request_id) values ($1,$2,$3,now() + interval '9 days', now() + interval '9 days 30 minutes',$4)", [A.practiceId, A.locationId, other.patient_id, reqId]))).rejects.toThrow();
    await asUser(manager)(() => q("insert into appointments (practice_id, location_id, patient_id, starts_at, ends_at, request_id) values ($1,$2,$3,now() + interval '9 days', now() + interval '9 days 30 minutes',$4)", [A.practiceId, A.locationId, p.patient_id, reqId]));
    expect((await q<{ status: string }>("select status from appointment_requests where id = $1", [reqId])).rows[0].status).toBe("CONFIRMED");
    expect((await q<{ source: string }>("select source from appointments where request_id = $1", [reqId])).rows[0].source).toBe("request");
  });

  it("a cancellation or no-show raises exactly one follow-up task", async () => {
    const p = await patient(A.practiceId, "fu.one@example.com");
    const id = await book(manager, A, p.patient_id, inDays(14));
    await asUser(manager)(() => q("update appointments set status = 'cancelled', cancel_reason = 'Patient called' where id = $1", [id]));
    await asUser(manager)(() => q("update appointments set notes = 'x' where id = $1", [id]));
    const t = await q<{ kind: string }>("select kind from follow_up_tasks where patient_id = $1", [p.patient_id]);
    expect(t.rows.filter((r) => r.kind === "cancellation_follow_up")).toHaveLength(1);
  });

  it("changes are audited by field name, never by value", async () => {
    const p = await patient(A.practiceId, "audit.appt@example.com");
    const id = await book(manager, A, p.patient_id, inDays(15));
    await asUser(manager)(() => q("update appointments set notes = 'Prefers late afternoons' where id = $1", [id]));
    const rows = (await q<{ metadata: unknown }>("select metadata from audit_logs where entity_type = 'appointment' and entity_id = $1", [id])).rows;
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(rows)).not.toContain("late afternoons");
  });
});

describe("reminders", () => {
  const runReminders = () => svc(async () => (await q<{ r: { enqueued: number; skipped: number } }>("select public.run_reminders() as r")).rows[0].r);
  const prepare = (id: string) => svc(async () => (await q<{ r: Record<string, unknown> }>("select public.prepare_reminder($1) as r", [id])).rows[0].r);
  const dueNow = (id: string) => q("update appointment_reminders set due_at = now() - interval '1 minute' where id = $1", [id]);
  const verifyEmail = async () => {
    await svc(() => q("insert into email_accounts (practice_id, from_name, from_email) values ($1,'Elm Street','reception@elm.example') on conflict (practice_id) do nothing", [A.practiceId]));
    await q("update email_accounts set domain_status = 'verified', status = 'connected' where practice_id = $1", [A.practiceId]);
  };

  it("one reminder is scheduled for 06:00 UK time the day before, and none for a past or imminent appointment", async () => {
    const p = await patient(A.practiceId, "rem.one@example.com");
    const id = await book(manager, A, p.patient_id, inDays(20, 14));
    const r = (await reminder(id)).rows;
    expect(r).toHaveLength(1);
    expect(r[0].status).toBe("pending");
    const due = new Date(r[0].due_at);
    const expected = new Date(inDays(19, 5)); // 06:00 BST = 05:00 UTC in summer, 06:00 UTC in winter
    expect(Math.abs(due.getTime() - expected.getTime())).toBeLessThanOrEqual(3600e3);
    const soon = await book(manager, A, p.patient_id, new Date(Date.now() + 90 * 60000), 15, { practitioner: hyg });
    expect((await reminder(soon)).rows[0]).toMatchObject({ status: "skipped", skip_reason: "too_late" });
  });

  it("cancelling skips the reminder; moving the appointment replaces it", async () => {
    const p = await patient(A.practiceId, "rem.two@example.com");
    const a = await book(manager, A, p.patient_id, inDays(21, 14));
    await asUser(manager)(() => q("update appointments set status = 'cancelled' where id = $1", [a]));
    expect((await reminder(a)).rows[0]).toMatchObject({ status: "skipped", skip_reason: "appointment_cancelled" });
    const b = await book(manager, A, p.patient_id, inDays(22, 14));
    const newStart = inDays(24, 14);
    await asUser(manager)(() => q("update appointments set starts_at = $2, ends_at = $3 where id = $1", [b, newStart.toISOString(), new Date(newStart.getTime() + 1800000).toISOString()]));
    const rows = (await reminder(b)).rows;
    expect(rows.map((x) => x.status).sort()).toEqual(["pending", "skipped"]);
    expect(rows.find((x) => x.status === "skipped")?.skip_reason).toBe("rescheduled");
  });

  it("sends by email only when the patient may be contacted and the practice's address is verified", async () => {
    const p = await patient(A.practiceId, "rem.email@example.com");
    const a = await book(manager, A, p.patient_id, inDays(25, 14));
    const rem = (await reminder(a)).rows[0];
    await dueNow(rem.id);
    expect((await runReminders()).enqueued).toBeGreaterThanOrEqual(1);
    expect((await runReminders()).enqueued).toBe(0);                       // idempotent: the job already exists
    // no verified sending address yet: falls back to "no channel" and a phone task
    expect(await prepare(rem.id)).toMatchObject({ action: "skip", reason: "no_channel" });
    expect((await q("select 1 from follow_up_tasks where patient_id = $1 and title like 'Remind a patient%'", [p.patient_id])).rows).toHaveLength(1);

    await verifyEmail();
    const p2 = await patient(A.practiceId, "rem.email2@example.com");
    const a2 = await book(manager, A, p2.patient_id, inDays(25, 15), 30, { practitioner: hyg });
    const rem2 = (await reminder(a2)).rows[0];
    const plan = await prepare(rem2.id);
    expect(plan).toMatchObject({ action: "send", channel: "email", location_name: expect.any(String) });
    const queued = await svc(async () => (await q<{ r: { message_id: string } }>("select public.queue_reminder_message($1,$2,'Reminder text') as r", [rem2.id, plan.conversation_id])).rows[0].r);
    const m = (await q<{ sender_type: string; status: string; purpose: string }>("select sender_type, status, purpose from messages where id = $1", [queued.message_id])).rows[0];
    expect(m).toMatchObject({ sender_type: "system", status: "queued", purpose: "service" });
    expect((await reminder(a2)).rows[0].status).toBe("queued");
    // sending twice is a no-op
    const again = await svc(async () => (await q<{ r: { duplicate?: boolean } }>("select public.queue_reminder_message($1,$2,'Again') as r", [rem2.id, plan.conversation_id])).rows[0].r);
    expect(again.duplicate).toBe(true);
    expect((await q("select 1 from messages where conversation_id = $1 and direction = 'outbound'", [plan.conversation_id])).rows).toHaveLength(1);
  });

  it("never reminds a patient who withdrew service messages or opted out, or whose address bounced", async () => {
    await verifyEmail();
    const out = await patient(A.practiceId, "rem.optout@example.com");
    const bounced = await patient(A.practiceId, "rem.bounced@example.com");
    const withdrawn = await patient(A.practiceId, "rem.withdrawn@example.com");
    await svc(() => q("insert into consent_records (practice_id, patient_id, purpose, channel, status, source) values ($1,$2,'all_messages','all','withdrawn','stop_keyword')", [A.practiceId, out.patient_id]));
    await svc(() => q("update patient_contacts set invalid_at = now() where patient_id = $1 and kind = 'email'", [bounced.patient_id]));
    await svc(() => q("insert into consent_records (practice_id, patient_id, purpose, channel, status, source) values ($1,$2,'reminders','email','withdrawn','staff_recorded')", [A.practiceId, withdrawn.patient_id]));
    for (const [i, pt] of [out, bounced, withdrawn].entries()) {
      const a = await book(manager, A, pt.patient_id, inDays(26, 9 + i), 30, { practitioner: null });
      expect(await prepare((await reminder(a)).rows[0].id)).toMatchObject({ action: "skip", reason: "no_channel" });
      expect((await q("select 1 from messages m join conversations c on c.id = m.conversation_id where c.patient_id = $1 and m.direction = 'outbound'", [pt.patient_id])).rows).toHaveLength(0);
    }
  });

  it("falls back to WhatsApp only inside the 24-hour window", async () => {
    const wa = (await svc(() => q<{ r: { patient_id: string; conversation_id: string } }>(
      "select public.ingest_inbound_message($1,$2,'447700900777','WA Synthetic',$3,'text','Hi',now(),'{}'::jsonb) as r", [A.practiceId, `evt-${randomUUID()}`, `wamid.${randomUUID()}`]))).rows[0].r;
    const a = await book(manager, A, wa.patient_id, inDays(27, 9), 30, { practitioner: null });
    const rem = (await reminder(a)).rows[0];
    expect(await prepare(rem.id)).toMatchObject({ action: "send", channel: "whatsapp", conversation_id: wa.conversation_id });

    const stale = (await svc(() => q<{ r: { patient_id: string; conversation_id: string } }>(
      "select public.ingest_inbound_message($1,$2,'447700900778','WA Stale',$3,'text','Hi',now() - interval '3 days','{}'::jsonb) as r", [A.practiceId, `evt-${randomUUID()}`, `wamid.${randomUUID()}`]))).rows[0].r;
    const a2 = await book(manager, A, stale.patient_id, inDays(27, 10), 30, { practitioner: null });
    expect(await prepare((await reminder(a2)).rows[0].id)).toMatchObject({ action: "skip", reason: "no_channel" });
  });

  it("the engine cannot be called by a signed-in user", async () => {
    await expect(asUser(manager)(() => q("select public.run_reminders()"))).rejects.toThrow();
    await expect(asUser(manager)(() => q("select public.prepare_reminder($1)", [randomUUID()]))).rejects.toThrow();
    await expect(asUser(manager)(() => q("insert into appointment_reminders (practice_id, appointment_id, for_starts_at, due_at) values ($1,$2,now(),now())", [A.practiceId, randomUUID()]))).rejects.toThrow();
  });
});
