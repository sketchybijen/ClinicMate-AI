import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { randomUUID } from "node:crypto";
import { as, createMember, createPracticeWithOwner, createTestDb, type TestPractice } from "../helpers/pg";

/** Automations and consent-gated contact against the real migrations. All data is synthetic. */
let db: PGlite;
let A: TestPractice; let B: TestPractice;
let manager: string; let receptionist: string; let dentist: string;

const asUser = (id: string) => <T,>(fn: () => Promise<T>) => as(db, { kind: "user", id }, fn);
const svc = <T,>(fn: () => Promise<T>) => as(db, { kind: "service" }, fn);
const q = <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params: unknown[] = []) => db.query<T>(sql, params);

async function patientWithEmail(practice: string, email: string) {
  const r = await svc(() => q<{ r: { patient_id: string; conversation_id: string } }>(
    "select public.ingest_inbound_email($1,$2,$3,'Synthetic','Hi',$4,'Hello',now(),'{}'::jsonb) as r", [practice, `evt-${randomUUID()}`, email, `<${randomUUID()}@x>`]));
  return r.rows[0].r;
}
const ageInbound = (conv: string, hours: number) =>
  svc(() => q("update conversations set last_inbound_at = now() - make_interval(hours => $2) where id = $1", [conv, hours]));
const run = (practice: string | null = null) =>
  svc(async () => (await q<{ r: Record<string, number> }>("select public.run_automations($1) as r", [practice])).rows[0].r);
const tasks = (practice: string, kind: string) =>
  q<{ id: string; status: string; priority: string; patient_id: string | null; assigned_to: string | null }>("select id, status, priority, patient_id, assigned_to from follow_up_tasks where practice_id = $1 and kind = $2", [practice, kind]);
const can = (patient: string, channel: string, purpose: string) =>
  svc(async () => (await q<{ r: { allowed: boolean; reason: string | null } }>("select public.can_contact($1,$2,$3) as r", [patient, channel, purpose])).rows[0].r);
const grant = (practice: string, patient: string, purpose: string, channel: string) =>
  svc(() => q("insert into consent_records (practice_id, patient_id, purpose, channel, status, source, evidence) values ($1,$2,$3,$4,'granted','signed_form','Signed form 2026')", [practice, patient, purpose, channel]));
const withdraw = (practice: string, patient: string, purpose: string, channel: string) =>
  svc(() => q("insert into consent_records (practice_id, patient_id, purpose, channel, status, source) values ($1,$2,$3,$4,'withdrawn','staff_recorded')", [practice, patient, purpose, channel]));

beforeAll(async () => {
  db = await createTestDb();
  A = await createPracticeWithOwner(db, "Elm Street Dental");
  B = await createPracticeWithOwner(db, "Riverside Dental Care");
  const ctx = { practiceId: A.practiceId, managerUserId: A.userId };
  manager = await createMember(db, ctx, "practice_manager");
  receptionist = await createMember(db, ctx, "receptionist");
  dentist = await createMember(db, ctx, "dentist");
});
afterAll(async () => { await db.close(); });

describe("unanswered enquiry automation", () => {
  it("creates one task for a message nobody answered, and never twice", async () => {
    const p = await patientWithEmail(A.practiceId, "unanswered.one@example.com");
    expect((await run(A.practiceId)).unanswered_enquiry).toBe(0);   // too recent
    await ageInbound(p.conversation_id, 6);
    expect((await run(A.practiceId)).unanswered_enquiry).toBeGreaterThanOrEqual(1);
    const t = await tasks(A.practiceId, "unanswered_enquiry");
    expect(t.rows.filter((r) => r.patient_id === p.patient_id)).toHaveLength(1);
    await run(A.practiceId); await run(null);
    expect((await tasks(A.practiceId, "unanswered_enquiry")).rows.filter((r) => r.patient_id === p.patient_id)).toHaveLength(1);
  });

  it("does not recreate a task a person already completed, but does for a NEW unanswered message", async () => {
    const p = await patientWithEmail(A.practiceId, "unanswered.done@example.com");
    await ageInbound(p.conversation_id, 6);
    await run(A.practiceId);
    await svc(() => q("update follow_up_tasks set status = 'done' where patient_id = $1", [p.patient_id]));
    await run(A.practiceId);
    expect((await q("select 1 from follow_up_tasks where patient_id = $1", [p.patient_id])).rows).toHaveLength(1);
    await svc(() => q("update conversations set last_inbound_at = now() - interval '5 hours' where id = $1", [p.conversation_id]));
    await run(A.practiceId);
    expect((await q("select 1 from follow_up_tasks where patient_id = $1", [p.patient_id])).rows).toHaveLength(2);
  });

  it("skips conversations that were answered, closed, opted out, or too old", async () => {
    const answered = await patientWithEmail(A.practiceId, "unanswered.answered@example.com");
    const closed = await patientWithEmail(A.practiceId, "unanswered.closed@example.com");
    const optedOut = await patientWithEmail(A.practiceId, "unanswered.optout@example.com");
    const old = await patientWithEmail(A.practiceId, "unanswered.old@example.com");
    for (const c of [answered, closed, optedOut]) await ageInbound(c.conversation_id, 6);
    await ageInbound(old.conversation_id, 24 * 20);
    await svc(() => q("insert into messages (practice_id, conversation_id, direction, sender_type, message_type, body, status) values ($1,$2,'outbound','staff','text','Hello','sent')", [A.practiceId, answered.conversation_id]));
    await svc(() => q("update conversations set status = 'closed' where id = $1", [closed.conversation_id]));
    await svc(() => q("update patients set opted_out = true where id = $1", [optedOut.patient_id]));
    await run(A.practiceId);
    for (const p of [answered, closed, optedOut, old]) {
      expect((await q("select 1 from follow_up_tasks where patient_id = $1", [p.patient_id])).rows).toHaveLength(0);
    }
  });

  it("assigns to the conversation's assignee, then the rule's, and ignores a person who left", async () => {
    const p = await patientWithEmail(A.practiceId, "unanswered.assign@example.com");
    await ageInbound(p.conversation_id, 6);
    await svc(() => q("update conversations set assigned_to = $2 where id = $1", [p.conversation_id, receptionist]));
    await run(A.practiceId);
    expect((await q<{ assigned_to: string }>("select assigned_to from follow_up_tasks where patient_id = $1", [p.patient_id])).rows[0].assigned_to).toBe(receptionist);

    const gone = await patientWithEmail(A.practiceId, "unanswered.gone@example.com");
    await ageInbound(gone.conversation_id, 6);
    await svc(() => q("update practice_members set status = 'suspended' where user_id = $1 and practice_id = $2", [dentist, A.practiceId]));
    await svc(() => q("update conversations set assigned_to = $2 where id = $1", [gone.conversation_id, dentist]));
    await expect(run(A.practiceId)).resolves.toBeTruthy();   // does not blow up the whole run
    expect((await q<{ assigned_to: string | null }>("select assigned_to from follow_up_tasks where patient_id = $1", [gone.patient_id])).rows[0].assigned_to).toBeNull();
    await svc(() => q("update practice_members set status = 'active' where user_id = $1 and practice_id = $2", [dentist, A.practiceId]));
  });

  it("only creates tasks inside the practice it is run for", async () => {
    const b = await patientWithEmail(B.practiceId, "unanswered.other@example.com");
    await ageInbound(b.conversation_id, 6);
    await run(A.practiceId);
    expect((await q("select 1 from follow_up_tasks where patient_id = $1", [b.patient_id])).rows).toHaveLength(0);
    await run(B.practiceId);
    const rows = (await q<{ practice_id: string }>("select practice_id from follow_up_tasks where patient_id = $1", [b.patient_id])).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].practice_id).toBe(B.practiceId);
  });
});

describe("lead automations", () => {
  it("flags a new enquiry nobody contacted, and chases one waiting on the patient", async () => {
    const p = await patientWithEmail(A.practiceId, "lead.new@example.com");
    const lead = (await q<{ id: string }>("select id from leads where patient_id = $1", [p.patient_id])).rows[0].id;
    expect((await run(A.practiceId)).new_lead_no_contact).toBe(0);
    await svc(() => q("update leads set created_at = now() - interval '30 hours' where id = $1", [lead]));
    await run(A.practiceId); await run(A.practiceId);
    expect((await q("select 1 from follow_up_tasks where lead_id = $1 and kind = 'new_lead'", [lead])).rows).toHaveLength(1);

    await svc(() => q("update leads set status = 'awaiting_patient' where id = $1", [lead]));
    // the updated_at trigger would reset the time, so age the row with triggers off
    await q("alter table leads disable trigger leads_updated_at"); await q("update leads set updated_at = now() - interval '80 hours' where id = $1", [lead]); await q("alter table leads enable trigger leads_updated_at");
    await run(A.practiceId); await run(A.practiceId);
    const chase = await q<{ priority: string }>("select priority from follow_up_tasks where lead_id = $1 and kind = 'awaiting_patient'", [lead]);
    expect(chase.rows).toHaveLength(1);
    expect(chase.rows[0].priority).toBe("low");
  });
});

describe("automation rules", () => {
  it("managers change thresholds; a receptionist can read but not change; another practice cannot see them", async () => {
    await asUser(manager)(() => q("insert into automation_rules (practice_id, rule_type, threshold_hours, priority) values ($1,'unanswered_enquiry',1,'high')", [A.practiceId]));
    expect((await asUser(receptionist)(() => q("select rule_type from automation_rules"))).rows).toHaveLength(1);
    await expect(asUser(receptionist)(() => q("update automation_rules set enabled = false where practice_id = $1", [A.practiceId])).then((r) => { if (!r.affectedRows) throw new Error("denied"); })).rejects.toThrow();
    await expect(asUser(receptionist)(() => q("insert into automation_rules (practice_id, rule_type, threshold_hours) values ($1,'new_lead_no_contact',5)", [A.practiceId]))).rejects.toThrow();
    expect((await asUser(B.userId)(() => q("select 1 from automation_rules"))).rows).toHaveLength(0);
    await expect(asUser(B.userId)(() => q("insert into automation_rules (practice_id, rule_type, threshold_hours) values ($1,'new_lead_no_contact',5)", [A.practiceId]))).rejects.toThrow();
  });

  it("a rule can be switched off, and its threshold applies", async () => {
    const p = await patientWithEmail(A.practiceId, "rule.threshold@example.com");
    await ageInbound(p.conversation_id, 2);              // rule from the previous test: 1 hour, high
    await run(A.practiceId);
    const t = await q<{ priority: string }>("select priority from follow_up_tasks where patient_id = $1", [p.patient_id]);
    expect(t.rows[0]?.priority).toBe("high");
    await svc(() => q("update automation_rules set enabled = false where practice_id = $1", [A.practiceId]));
    const p2 = await patientWithEmail(A.practiceId, "rule.off@example.com");
    await ageInbound(p2.conversation_id, 30);
    await run(A.practiceId);
    expect((await q("select 1 from follow_up_tasks where patient_id = $1", [p2.patient_id])).rows).toHaveLength(0);
  });

  it("refuses an assignee who does not work in the practice, and out-of-range thresholds", async () => {
    await expect(asUser(manager)(() => q("insert into automation_rules (practice_id, rule_type, threshold_hours, assigned_to) values ($1,'awaiting_patient_chase',5,$2)", [A.practiceId, B.userId]))).rejects.toThrow();
    await expect(asUser(manager)(() => q("insert into automation_rules (practice_id, rule_type, threshold_hours) values ($1,'awaiting_patient_chase',0)", [A.practiceId]))).rejects.toThrow();
  });

  it("the engine cannot be run by a signed-in user", async () => {
    await expect(asUser(manager)(() => q("select public.run_automations($1)", [A.practiceId]))).rejects.toThrow();
  });
});

describe("can_contact", () => {
  it("allows service replies by default, refuses marketing and recall without a recorded grant", async () => {
    const p = await patientWithEmail(A.practiceId, "contact.default@example.com");
    expect(await can(p.patient_id, "email", "service")).toEqual({ allowed: true, reason: null });
    expect(await can(p.patient_id, "email", "reminders")).toEqual({ allowed: true, reason: null });
    expect((await can(p.patient_id, "email", "marketing")).reason).toBe("no_consent");
    expect((await can(p.patient_id, "email", "recall")).reason).toBe("no_consent");
  });

  it("a grant is per channel; a withdrawal wins; STOP-all overrides earlier grants", async () => {
    const p = await patientWithEmail(A.practiceId, "contact.grant@example.com");
    await grant(A.practiceId, p.patient_id, "marketing", "email");
    expect((await can(p.patient_id, "email", "marketing")).allowed).toBe(true);
    expect((await can(p.patient_id, "whatsapp", "marketing")).allowed).toBe(false);   // different channel (and no number)
    await withdraw(A.practiceId, p.patient_id, "marketing", "email");
    expect((await can(p.patient_id, "email", "marketing")).reason).toBe("consent_withdrawn");
    await grant(A.practiceId, p.patient_id, "marketing", "email");
    await withdraw(A.practiceId, p.patient_id, "all_messages", "all");
    const r = await can(p.patient_id, "email", "service");
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe("opted_out");
  });

  it("imported contact details never count as consent: an import cannot record a grant", async () => {
    const p = await patientWithEmail(A.practiceId, "contact.import@example.com");
    await expect(svc(() => q("insert into consent_records (practice_id, patient_id, purpose, channel, status, source, evidence) values ($1,$2,'marketing','email','granted','system','imported')", [A.practiceId, p.patient_id]))).rejects.toThrow();
    expect((await can(p.patient_id, "email", "marketing")).allowed).toBe(false);
  });

  it("a bounced address cannot be used, and an unknown patient is refused", async () => {
    const p = await patientWithEmail(A.practiceId, "contact.bounced@example.com");
    await svc(() => q("update patient_contacts set invalid_at = now(), invalid_reason = 'bounced' where patient_id = $1 and kind = 'email'", [p.patient_id]));
    expect((await can(p.patient_id, "email", "service")).reason).toBe("no_contact");
    expect((await can(randomUUID(), "email", "service")).reason).toBe("no_patient");
    await expect(can(p.patient_id, "sms", "service")).rejects.toThrow();
    await expect(can(p.patient_id, "email", "spam")).rejects.toThrow();
  });
});

describe("marketing sends", () => {
  const send = (practice: string, conv: string, body: string) =>
    svc(async () => (await q<{ r: { message_id: string; job_id: string } }>("select public.queue_marketing_message($1,$2,$3,$4) as r", [practice, conv, body, manager])).rows[0].r);

  it("is refused without consent, queues with a stop line and the marketing purpose with consent", async () => {
    const p = await patientWithEmail(A.practiceId, "market.one@example.com");
    await expect(send(A.practiceId, p.conversation_id, "Spring offer")).rejects.toThrow(/marketing not permitted: no_consent/);
    expect((await q("select 1 from messages where conversation_id = $1 and direction = 'outbound'", [p.conversation_id])).rows).toHaveLength(0);

    await grant(A.practiceId, p.patient_id, "marketing", "email");
    const r = await send(A.practiceId, p.conversation_id, "Spring offer");
    const m = (await q<{ body: string; purpose: string; status: string }>("select body, purpose, status from messages where id = $1", [r.message_id])).rows[0];
    expect(m.purpose).toBe("marketing");
    expect(m.status).toBe("queued");
    expect(m.body).toMatch(/Reply STOP/i);
    const again = await send(A.practiceId, p.conversation_id, "Another offer. Reply STOP to unsubscribe.");
    expect((await q<{ body: string }>("select body from messages where id = $1", [again.message_id])).rows[0].body.match(/stop/gi)).toHaveLength(1);
  });

  it("is refused after consent is withdrawn and across practices, and cannot be called by a user", async () => {
    const p = await patientWithEmail(A.practiceId, "market.two@example.com");
    await grant(A.practiceId, p.patient_id, "marketing", "email");
    await withdraw(A.practiceId, p.patient_id, "marketing", "email");
    await expect(send(A.practiceId, p.conversation_id, "Offer")).rejects.toThrow(/consent_withdrawn/);
    await expect(send(B.practiceId, p.conversation_id, "Offer")).rejects.toThrow(/not found/);
    await expect(asUser(manager)(() => q("select public.queue_marketing_message($1,$2,'x',$3)", [A.practiceId, p.conversation_id, manager]))).rejects.toThrow();
  });

  it("ordinary messages keep the service purpose", async () => {
    const p = await patientWithEmail(A.practiceId, "market.service@example.com");
    const r = await svc(async () => (await q<{ r: { message_id: string } }>("select public.queue_outbound_message($1,$2,'Hello','staff',null,$3,null) as r", [A.practiceId, p.conversation_id, manager])).rows[0].r);
    expect((await q<{ purpose: string }>("select purpose from messages where id = $1", [r.message_id])).rows[0].purpose).toBe("service");
  });
});
