import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { randomUUID } from "node:crypto";
import { as, createMember, createPracticeWithOwner, createTestDb, type TestPractice } from "../helpers/pg";

/**
 * One patient, from first contact to erasure, across every module (Phase 8).
 *
 * These are end-to-end across the SYSTEM, not through a browser: the real migrations, the real
 * functions, in order, with the handovers between modules that unit tests cannot see — an email
 * becoming a conversation, a conversation becoming an appointment, an appointment becoming a
 * reminder, a STOP silencing all of it, and an erasure removing it. All data is synthetic.
 */
let db: PGlite;
let P: TestPractice;
let manager: string; let receptionist: string; let dentist: string;
let practitioner: string;

const asUser = (id: string) => <T,>(fn: () => Promise<T>) => as(db, { kind: "user", id }, fn);
const svc = <T,>(fn: () => Promise<T>) => as(db, { kind: "service" }, fn);
const q = <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params: unknown[] = []) => db.query<T>(sql, params);
const one = async <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => (await q<T>(sql, params)).rows[0];

beforeAll(async () => {
  db = await createTestDb();
  P = await createPracticeWithOwner(db, "Elm Street Dental");
  const ctx = { practiceId: P.practiceId, managerUserId: P.userId };
  manager = await createMember(db, ctx, "practice_manager");
  receptionist = await createMember(db, ctx, "receptionist");
  dentist = await createMember(db, ctx, "dentist");
  practitioner = (await asUser(manager)(() => q<{ id: string }>(
    "insert into practitioners (practice_id, display_name, kind) values ($1,'Dr Synthetic','dentist') returning id", [P.practiceId]))).rows[0].id;
  await svc(() => q("insert into email_accounts (practice_id, from_name, from_email) values ($1,'Elm Street','reception@elm.example')", [P.practiceId]));
  await q("update email_accounts set domain_status = 'verified', status = 'connected' where practice_id = $1", [P.practiceId]);
});
afterAll(async () => { await db.close(); });

describe("a new patient, from first email to erasure", () => {
  const state: Record<string, string> = {};

  it("1. an email from a stranger creates a patient, an enquiry and a conversation", async () => {
    const r = await svc(async () => (await q<{ r: { patient_id: string; conversation_id: string; message_id: string; patient_created: boolean } }>(
      "select public.ingest_inbound_email($1,$2,'new.patient@example.com','Alex Synthetic','Toothache',$3,'My tooth hurts, can I come in?',now(),'{}'::jsonb) as r",
      [P.practiceId, `evt-${randomUUID()}`, `<${randomUUID()}@mail.example>`])).rows[0].r);
    Object.assign(state, { patient: r.patient_id, conversation: r.conversation_id, message: r.message_id });

    expect(r.patient_created).toBe(true);
    const patient = await one<{ status: string; source: string; opted_out: boolean }>("select status, source, opted_out from patients where id = $1", [r.patient_id]);
    expect(patient).toMatchObject({ status: "enquiry", source: "email", opted_out: false });
    expect(await one("select 1 from leads where patient_id = $1 and status = 'new'", [r.patient_id])).toBeTruthy();
    const conv = await one<{ channel: string; status: string; unread_count: number }>("select channel, status, unread_count from conversations where id = $1", [r.conversation_id]);
    expect(conv).toMatchObject({ channel: "email", status: "open", unread_count: 1 });
    // A job is queued for the assistant to look at it: nothing is sent by the webhook itself.
    expect(await one("select 1 from jobs where type = 'process_inbound_message' and payload ->> 'message_id' = $1", [r.message_id])).toBeTruthy();
  });

  it("2. the assistant drafts a reply but never sends it, because this is email", async () => {
    const r = await svc(async () => (await q<{ r: { suggestion_id: string; message_id: string | null } }>(
      `select public.apply_ai_decision(
         p_practice_id => $1, p_conversation_id => $2, p_in_reply_to => $3,
         p_body => 'Thanks for writing. Our reception team will come back to you with times.',
         p_ai_meta => '{"model":"test"}'::jsonb, p_collected_fields => '{}'::jsonb,
         p_handoff_reason => null, p_handoff_details => null, p_appointment => null,
         p_pause_ai => false, p_as_suggestion => true) as r`,
      [P.practiceId, state.conversation, state.message])).rows[0].r);
    expect(r.suggestion_id).toBeTruthy();
    expect(r.message_id ?? null).toBeNull();
    expect(await one("select 1 from messages where conversation_id = $1 and direction = 'outbound'", [state.conversation])).toBeUndefined();
    state.suggestion = r.suggestion_id;
  });

  it("3. a receptionist approves the draft, and only then is anything queued to send", async () => {
    const queued = await svc(async () => (await q<{ r: { message_id: string } }>(
      "select public.queue_outbound_message($1,$2,'Thanks for writing. Would Tuesday at 10am suit you?','staff',null,$3,null) as r",
      [P.practiceId, state.conversation, receptionist])).rows[0].r);
    await asUser(receptionist)(() => q("select public.resolve_message_suggestion($1,'used')", [state.suggestion]));

    const message = await one<{ status: string; sender_type: string; purpose: string }>("select status, sender_type, purpose from messages where id = $1", [queued.message_id]);
    expect(message).toMatchObject({ status: "queued", sender_type: "staff", purpose: "service" });
    expect(await one<{ status: string }>("select status from message_suggestions where id = $1", [state.suggestion])).toMatchObject({ status: "used" });
    expect(await one("select 1 from jobs where type = 'send_message' and payload ->> 'message_id' = $1", [queued.message_id])).toBeTruthy();
  });

  it("4. an unanswered follow-up message raises a task for the team, once", async () => {
    await svc(() => q(
      "select public.ingest_inbound_email($1,$2,'new.patient@example.com','Alex Synthetic','Re: Toothache',$3,'Tuesday works, thank you',now(),'{}'::jsonb)",
      [P.practiceId, `evt-${randomUUID()}`, `<${randomUUID()}@mail.example>`]));
    // The reply in step 3 went out before this message arrived, so nobody has answered the newest one.
    await svc(() => q("update messages set created_at = now() - interval '8 hours' where conversation_id = $1 and direction = 'outbound'", [state.conversation]));
    await svc(() => q("update conversations set last_inbound_at = now() - interval '6 hours' where id = $1", [state.conversation]));

    const first = await svc(async () => (await q<{ r: Record<string, number> }>("select public.run_automations($1) as r", [P.practiceId])).rows[0].r);
    expect(first.unanswered_enquiry).toBe(1);
    await svc(() => q("select public.run_automations($1)", [P.practiceId]));
    const tasks = await q("select 1 from follow_up_tasks where patient_id = $1 and kind = 'unanswered_enquiry'", [state.patient]);
    expect(tasks.rows).toHaveLength(1);
  });

  it("5. the appointment is booked, which confirms the request and schedules one reminder", async () => {
    const request = await one<{ id: string }>(
      `insert into appointment_requests (practice_id, patient_id, customer_name, whatsapp_number, service_name, preferred_date, preferred_time)
       values ($1,$2,'Alex Synthetic','447700900555','Emergency appointment', current_date + 7, 'morning') returning id`, [P.practiceId, state.patient]);
    const starts = new Date(Date.now() + 7 * 864e5); starts.setUTCHours(10, 0, 0, 0);

    const appointment = await asUser(receptionist)(() => one<{ id: string }>(
      `insert into appointments (practice_id, location_id, patient_id, practitioner_id, appointment_type, starts_at, ends_at, request_id)
       values ($1,$2,$3,$4,'emergency',$5,$6,$7) returning id`,
      [P.practiceId, P.locationId, state.patient, practitioner, starts.toISOString(), new Date(starts.getTime() + 18e5).toISOString(), request.id]));
    state.appointment = appointment.id;

    expect(await one<{ status: string }>("select status from appointment_requests where id = $1", [request.id])).toMatchObject({ status: "CONFIRMED" });
    const reminder = await one<{ status: string }>("select status from appointment_reminders where appointment_id = $1", [appointment.id]);
    expect(reminder).toMatchObject({ status: "pending" });
    // The same slot cannot be given to someone else.
    await expect(asUser(receptionist)(() => q(
      `insert into appointments (practice_id, location_id, patient_id, practitioner_id, starts_at, ends_at)
       values ($1,$2,$3,$4,$5,$6)`,
      [P.practiceId, P.locationId, state.patient, practitioner, starts.toISOString(), new Date(starts.getTime() + 18e5).toISOString()]))).rejects.toThrow(/already has an appointment/);
  });

  it("6. the day before, the reminder goes out by email because the patient may be contacted", async () => {
    const reminder = await one<{ id: string }>("select id from appointment_reminders where appointment_id = $1", [state.appointment]);
    await svc(() => q("update appointment_reminders set due_at = now() - interval '1 minute' where id = $1", [reminder.id]));

    const queuedJobs = await svc(async () => (await q<{ r: { enqueued: number } }>("select public.run_reminders() as r")).rows[0].r);
    expect(queuedJobs.enqueued).toBe(1);

    const plan = await svc(async () => (await q<{ r: { action: string; channel: string; conversation_id: string } }>("select public.prepare_reminder($1) as r", [reminder.id])).rows[0].r);
    expect(plan).toMatchObject({ action: "send", channel: "email" });
    const sent = await svc(async () => (await q<{ r: { message_id: string } }>(
      "select public.queue_reminder_message($1,$2,'Hello Alex, this is a reminder of your appointment...') as r", [reminder.id, plan.conversation_id])).rows[0].r);
    expect(await one<{ sender_type: string; purpose: string }>("select sender_type, purpose from messages where id = $1", [sent.message_id]))
      .toMatchObject({ sender_type: "system", purpose: "service" });
    expect(await one<{ status: string }>("select status from appointment_reminders where id = $1", [reminder.id])).toMatchObject({ status: "queued" });
  });

  it("7. a clinical document is filed, and reception cannot see it", async () => {
    const doc = await asUser(dentist)(() => one<{ id: string }>(
      `insert into documents (practice_id, patient_id, category, title, file_name, mime_type, storage_path, status, size_bytes)
       values ($1,$2,'radiograph','Emergency bitewing','x.jpg','image/jpeg',$3,'ready',2048) returning id`,
      [P.practiceId, state.patient, `${P.practiceId}/${randomUUID()}.jpg`]));
    state.document = doc.id;

    expect((await asUser(dentist)(() => q("select 1 from documents where id = $1", [doc.id]))).rows).toHaveLength(1);
    expect((await asUser(receptionist)(() => q("select 1 from documents where id = $1", [doc.id]))).rows).toHaveLength(0);
    await asUser(dentist)(() => q("select public.log_document_access($1)", [doc.id]));
    expect(await one("select 1 from audit_logs where action = 'document.download' and entity_id = $1", [doc.id])).toBeTruthy();
  });

  it("8. STOP silences everything: no marketing, no recall, no reminders", async () => {
    await svc(() => q(
      "insert into consent_records (practice_id, patient_id, purpose, channel, status, source) values ($1,$2,'all_messages','all','withdrawn','stop_keyword')",
      [P.practiceId, state.patient]));

    expect(await one<{ opted_out: boolean }>("select opted_out from patients where id = $1", [state.patient])).toMatchObject({ opted_out: true });
    for (const purpose of ["service", "reminders", "recall", "marketing"]) {
      const verdict = await svc(async () => (await q<{ r: { allowed: boolean; reason: string } }>("select public.can_contact($1,'email',$2) as r", [state.patient, purpose])).rows[0].r);
      expect({ purpose, ...verdict }).toMatchObject({ purpose, allowed: false, reason: "opted_out" });
    }
    await expect(svc(() => q("select public.queue_marketing_message($1,$2,'An offer',$3)", [P.practiceId, state.conversation, manager]))).rejects.toThrow(/marketing not permitted/);

    // A later appointment gets no automatic reminder; the team is asked to phone instead.
    const starts = new Date(Date.now() + 9 * 864e5); starts.setUTCHours(9, 0, 0, 0);
    const later = await asUser(receptionist)(() => one<{ id: string }>(
      `insert into appointments (practice_id, location_id, patient_id, appointment_type, starts_at, ends_at)
       values ($1,$2,$3,'check_up',$4,$5) returning id`,
      [P.practiceId, P.locationId, state.patient, starts.toISOString(), new Date(starts.getTime() + 18e5).toISOString()]));
    const reminder = await one<{ id: string }>("select id from appointment_reminders where appointment_id = $1", [later.id]);
    const plan = await svc(async () => (await q<{ r: { action: string; reason: string } }>("select public.prepare_reminder($1) as r", [reminder.id])).rows[0].r);
    expect(plan).toMatchObject({ action: "skip", reason: "no_channel" });
    expect(await one("select 1 from follow_up_tasks where patient_id = $1 and title like 'Remind a patient%'", [state.patient])).toBeTruthy();
  });

  it("9. the whole record can be handed over, then erased, files and all", async () => {
    const exported = await asUser(manager)(async () => (await q<{ r: Record<string, unknown> }>("select public.export_patient_data($1) as r", [state.patient])).rows[0].r);
    expect(JSON.stringify(exported)).toContain("new.patient@example.com");

    const paths = (await q<{ storage_path: string }>("select storage_path from documents where patient_id = $1", [state.patient])).rows.map((r) => r.storage_path);
    expect(paths.length).toBeGreaterThan(0);

    await asUser(manager)(() => q("select public.erase_patient($1,'patient_request')", [state.patient]));

    for (const table of ["patients", "conversations", "messages", "documents", "appointments", "follow_up_tasks", "consent_records", "leads"]) {
      const left = await q(`select 1 from ${table} where ${table === "patients" ? "id" : "patient_id"} = $1`, [state.patient]).catch(() => ({ rows: [] }));
      expect({ table, rows: left.rows.length }).toEqual({ table, rows: 0 });
    }
    // The files are queued to leave storage, and the erasure itself stays in the audit log.
    const queued = (await q<{ reason: string }>("select reason from storage_deletions where storage_path = any($1)", [paths])).rows;
    expect(queued.map((r) => r.reason)).toEqual(paths.map(() => "erased"));
    const audit = await one<{ metadata: Record<string, unknown> }>("select metadata from audit_logs where action = 'patient.erase' and entity_id = $1", [state.patient]);
    expect(audit.metadata).toMatchObject({ reason: "patient_request" });
    expect(JSON.stringify(audit.metadata)).not.toContain("new.patient@example.com");
  });
});
