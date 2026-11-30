import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { randomUUID } from "node:crypto";
import { as, createMember, createPracticeWithOwner, createTestDb, createUser, type TestPractice } from "../helpers/pg";
import { PHONE_CASES } from "../helpers/phone-cases";

/**
 * Patient CRM against the real migrations: patients, contacts, consent ledger, leads, tasks, audit
 * log, duplicate-safe ingestion, search, timeline, export, erasure and match reviews.
 * All data is synthetic.
 */
let db: PGlite;
let A: TestPractice;
let B: TestPractice;
let manager: string;
let dentist: string;
let receptionist: string;
let adminStaff: string;

const asUser = (id: string) => <T,>(fn: () => Promise<T>) => as(db, { kind: "user", id }, fn);
const svc = <T,>(fn: () => Promise<T>) => as(db, { kind: "service" }, fn);
const q = <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params: unknown[] = []) => db.query<T>(sql, params);

type UpsertResult = { patient_id: string; created: boolean; filled: string[]; conflicts: string[] };
const upsert = (user: string, practice: string, payload: Record<string, unknown>, target: string | null = null) =>
  asUser(user)(async () => (await q<{ r: UpsertResult }>("select public.upsert_patient_from_payload($1, $2::jsonb, $3) as r", [practice, JSON.stringify(payload), target])).rows[0].r);
const upsertSvc = (practice: string, payload: Record<string, unknown>, target: string | null = null) =>
  svc(async () => (await q<{ r: UpsertResult }>("select public.upsert_patient_from_payload($1, $2::jsonb, $3) as r", [practice, JSON.stringify(payload), target])).rows[0].r);

async function ingest(practice: string, wa: string, body = "Hello", profile: string | null = "WhatsApp Name") {
  const r = await svc(() => q<{ r: { duplicate: boolean; patient_id: string; patient_created: boolean; conversation_id: string; message_id: string } }>(
    "select public.ingest_inbound_message($1, $2, $3, $4, $5, 'text', $6, now(), $7::jsonb) as r",
    [practice, `evt-${randomUUID()}`, wa, profile, `wamid.${randomUUID()}`, body, JSON.stringify({ from: wa, text: body })]));
  return r.rows[0].r;
}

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

describe("normalise_phone", () => {
  for (const [input, expected] of PHONE_CASES) {
    it(`${JSON.stringify(input)} -> ${expected}`, async () => {
      const r = await q<{ n: string | null }>("select public.normalise_phone($1) as n", [input]);
      expect(r.rows[0].n).toBe(expected);
    });
  }
});

describe("creating patients", () => {
  it("staff create a patient through the duplicate-aware function; users cannot insert directly", async () => {
    const r = await upsert(receptionist, A.practiceId, { first_name: "Alice", last_name: "Synthetic", date_of_birth: "1985-03-02", mobile: "07700 900111", email: "Alice@Example.com" });
    expect(r.created).toBe(true);
    const p = (await q<{ name: string; status: string; source: string; wa_id: string | null }>("select name, status, source, wa_id from patients where id = $1", [r.patient_id])).rows[0];
    expect(p).toEqual({ name: "Alice Synthetic", status: "active", source: "manual", wa_id: null });
    await expect(asUser(receptionist)(() => q("insert into patients (practice_id, first_name) values ($1, 'Direct')", [A.practiceId]))).rejects.toThrow(/permission denied/);
  });

  it("every practice role may create patients; another practice's user may not", async () => {
    for (const u of [manager, dentist, adminStaff, A.userId]) {
      expect((await upsert(u, A.practiceId, { first_name: "Role", last_name: `Test${u.slice(0, 4)}` })).created).toBe(true);
    }
    await expect(upsert(B.userId, A.practiceId, { first_name: "Evil", last_name: "Intruder" })).rejects.toThrow(/permission/);
  });

  it("rejects invalid sources and a patient with no identity", async () => {
    await expect(upsert(receptionist, A.practiceId, { first_name: "X", source: "whatsapp" })).rejects.toThrow(/invalid source/);
    await expect(upsert(receptionist, A.practiceId, { mobile: "07700 900999" })).rejects.toThrow(/patients_has_identity/);
  });

  it("a structured name overrides the WhatsApp profile name", async () => {
    const { patient_id } = await ingest(A.practiceId, "447700900201", "Hi", "Bob WA");
    await asUser(receptionist)(() => q("update patients set first_name = 'Robert', last_name = 'Synthetic' where id = $1", [patient_id]));
    expect((await q<{ name: string }>("select name from patients where id = $1", [patient_id])).rows[0].name).toBe("Robert Synthetic");
  });

  it("users cannot change protected columns (wa_id, source, opted_out, practice_id)", async () => {
    const { patient_id } = await ingest(A.practiceId, "447700900202");
    for (const col of ["wa_id = '1'", "source = 'manual'", "opted_out = true", `practice_id = '${B.practiceId}'`]) {
      await expect(asUser(manager)(() => q(`update patients set ${col} where id = $1`, [patient_id]))).rejects.toThrow(/permission denied/);
    }
  });

  it("rejects dates of birth before 1900", async () => {
    await expect(upsert(receptionist, A.practiceId, { first_name: "Old", date_of_birth: "1850-01-01" })).rejects.toThrow(/check/i);
  });
});

describe("contacts", () => {
  it("normalises on the way in and ignores any client-supplied normalised value", async () => {
    const { patient_id } = await upsert(receptionist, A.practiceId, { first_name: "Carol", last_name: "Contact" });
    await asUser(receptionist)(() => q("insert into patient_contacts (practice_id, patient_id, kind, value, is_primary) values ($1, $2, 'mobile', '07912 345678', true)", [A.practiceId, patient_id]));
    await asUser(receptionist)(() => q("insert into patient_contacts (practice_id, patient_id, kind, value, is_primary) values ($1, $2, 'email', 'Carol@Example.COM', true)", [A.practiceId, patient_id]));
    const rows = (await q<{ kind: string; normalised_value: string; source: string }>("select kind, normalised_value, source from patient_contacts where patient_id = $1 order by kind", [patient_id])).rows;
    expect(rows).toEqual([{ kind: "email", normalised_value: "carol@example.com", source: "manual" }, { kind: "mobile", normalised_value: "447912345678", source: "manual" }]);
    await expect(asUser(receptionist)(() => q("insert into patient_contacts (practice_id, patient_id, kind, value, normalised_value) values ($1, $2, 'phone', '020 7946 0958', 'x')", [A.practiceId, patient_id]))).rejects.toThrow(/permission denied/);
  });

  it("rejects invalid phones and emails, duplicates, and two primaries of a kind", async () => {
    const { patient_id } = await upsert(receptionist, A.practiceId, { first_name: "Dan", last_name: "Contact", mobile: "07912 111111" });
    const add = (kind: string, value: string, primary = false) => asUser(receptionist)(() => q("insert into patient_contacts (practice_id, patient_id, kind, value, is_primary) values ($1,$2,$3,$4,$5)", [A.practiceId, patient_id, kind, value, primary]));
    await expect(add("mobile", "12")).rejects.toThrow(/invalid phone/);
    await expect(add("email", "not-an-email")).rejects.toThrow(/invalid email/);
    await expect(add("mobile", "+44 7912 111111")).rejects.toThrow(/unique|duplicate/i);
    await expect(add("mobile", "07912 222222", true)).rejects.toThrow(/patient_contacts_one_primary/);
    await expect(add("mobile", "07912 222222", false)).resolves.toBeTruthy();
  });

  it("a contact cannot be attached to another practice's patient (composite FK, RLS)", async () => {
    const other = await upsertSvc(B.practiceId, { first_name: "Eve", last_name: "Other" });
    await expect(asUser(receptionist)(() => q("insert into patient_contacts (practice_id, patient_id, kind, value) values ($1, $2, 'mobile', '07912 333333')", [A.practiceId, other.patient_id]))).rejects.toThrow(/foreign key|violates/i);
    await expect(asUser(receptionist)(() => q("insert into patient_contacts (practice_id, patient_id, kind, value) values ($1, $2, 'mobile', '07912 333333')", [B.practiceId, other.patient_id]))).rejects.toThrow(/row-level security/);
  });
});

describe("upsert_patient_from_payload never overwrites", () => {
  it("fills blanks, reports conflicts, adds contacts and the external id once", async () => {
    const first = await upsertSvc(A.practiceId, { first_name: "Frank", last_name: "Merge", source: "pms_sync", external_system: "Dentally", external_id: "D-100", mobile: "07700 900300" });
    expect(first).toMatchObject({ created: true, conflicts: [] });
    const again = await upsertSvc(A.practiceId, {
      first_name: "Franklin", last_name: "Merge", date_of_birth: "1970-05-05", email: "frank@example.com", mobile: "+44 7700 900300",
      source: "pms_sync", external_system: "dentally", external_id: "D-100",
    }, first.patient_id);
    expect(again.conflicts).toEqual(["first_name"]);                       // "Frank" kept, "Franklin" reported
    expect([...again.filled].sort()).toEqual(["date_of_birth", "email"]);   // blanks filled; same mobile not duplicated
    const p = (await q<{ first_name: string; date_of_birth: string }>("select first_name, date_of_birth::text from patients where id = $1", [first.patient_id])).rows[0];
    expect(p).toEqual({ first_name: "Frank", date_of_birth: "1970-05-05" });
    expect((await q("select 1 from patient_contacts where patient_id = $1", [first.patient_id])).rows).toHaveLength(2);
    expect((await q<{ system: string; external_id: string; last_synced_at: string | null }>("select system, external_id, last_synced_at from patient_external_ids where patient_id = $1", [first.patient_id])).rows).toMatchObject([{ system: "dentally", external_id: "D-100" }]);
  });

  it("reports an external id that already belongs to another patient, and a different id for the same system", async () => {
    const a = await upsertSvc(A.practiceId, { first_name: "Gina", last_name: "Ext", source: "pms_sync", external_system: "exact", external_id: "E-1" });
    const b = await upsertSvc(A.practiceId, { first_name: "Hugh", last_name: "Ext", source: "pms_sync" });
    const clash = await upsertSvc(A.practiceId, { source: "pms_sync", external_system: "exact", external_id: "E-1" }, b.patient_id);
    expect(clash.conflicts).toContain("external_id");
    const differs = await upsertSvc(A.practiceId, { source: "pms_sync", external_system: "exact", external_id: "E-2" }, a.patient_id);
    expect(differs.conflicts).toContain("external_id");
    expect((await q<{ external_id: string }>("select external_id from patient_external_ids where patient_id = $1", [a.patient_id])).rows[0].external_id).toBe("E-1");
  });

  it("refuses a target patient from another practice", async () => {
    const other = await upsertSvc(B.practiceId, { first_name: "Ivy", last_name: "Other" });
    await expect(upsertSvc(A.practiceId, { first_name: "Ivy" }, other.patient_id)).rejects.toThrow(/not found for this practice/);
  });

  it("anonymous callers cannot call it", async () => {
    await expect(as(db, { kind: "anon" }, () => q("select public.upsert_patient_from_payload($1, '{}'::jsonb)", [A.practiceId]))).rejects.toThrow(/permission denied/);
  });
});

describe("consent ledger", () => {
  let patient: string;
  beforeAll(async () => { patient = (await upsert(receptionist, A.practiceId, { first_name: "Jill", last_name: "Consent", mobile: "07700 900400" })).patient_id; });
  const record = (user: string, purpose: string, channel: string, status: string, source: string, evidence: string | null = null) =>
    asUser(user)(() => q("select public.record_consent($1,$2,$3,$4,$5,$6)", [patient, purpose, channel, status, source, evidence]));
  const status = (purpose: string, channel: string) => svc(async () => (await q<{ s: string }>("select public.consent_status($1,$2,$3) as s", [patient, purpose, channel])).rows[0].s);

  it("starts with no consent at all, even though contact details exist", async () => {
    expect(await status("marketing", "whatsapp")).toBe("none");
    expect(await status("reminders", "email")).toBe("none");
  });

  it("a grant needs a patient-evidence source AND written evidence", async () => {
    await expect(record(receptionist, "marketing", "whatsapp", "granted", "verbal_recorded")).rejects.toThrow(/consent_grant_needs_evidence/);
    await expect(record(receptionist, "marketing", "whatsapp", "granted", "staff_recorded", "Spoke to patient on the phone")).rejects.toThrow(/consent_grant_needs_evidence/);
    await expect(record(receptionist, "marketing", "whatsapp", "granted", "csv_import", "from file")).rejects.toThrow(/check/i);
    await expect(record(receptionist, "marketing", "whatsapp", "granted", "pms_sync", "from PMS")).rejects.toThrow(/check/i);
    expect(await status("marketing", "whatsapp")).toBe("none");
  });

  it("records a grant with evidence, and the latest entry wins", async () => {
    await record(receptionist, "reminders", "whatsapp", "granted", "patient_message", "Patient replied YES to reminders on WhatsApp");
    expect(await status("reminders", "whatsapp")).toBe("granted");
    await record(receptionist, "reminders", "whatsapp", "withdrawn", "staff_recorded", "Patient asked on the phone to stop reminders");
    expect(await status("reminders", "whatsapp")).toBe("withdrawn");
  });

  it("is append-only for users and for the server", async () => {
    await expect(asUser(manager)(() => q("update consent_records set status = 'granted'"))).rejects.toThrow(/permission denied/);
    await expect(asUser(manager)(() => q("delete from consent_records"))).rejects.toThrow(/permission denied/);
    await expect(svc(() => q("update consent_records set evidence = 'tampered'"))).rejects.toThrow(/append-only/);
    await expect(asUser(manager)(() => q("insert into consent_records (practice_id, patient_id, purpose, channel, status, source, evidence) values ($1,$2,'marketing','email','granted','signed_form','forged')", [A.practiceId, patient]))).rejects.toThrow(/permission denied/);
  });

  it("users cannot use the automatic-only sources", async () => {
    await expect(record(receptionist, "all_messages", "all", "withdrawn", "stop_keyword")).rejects.toThrow(/reserved/);
    await expect(record(receptionist, "all_messages", "all", "withdrawn", "system")).rejects.toThrow(/reserved/);
  });

  it("withdrawing all messages sets the stop flag and overrides earlier specific grants; a later grant with evidence is honoured", async () => {
    await record(receptionist, "marketing", "email", "granted", "signed_form", "Signed registration form, tick box 4");
    expect(await status("marketing", "email")).toBe("granted");
    await record(receptionist, "all_messages", "all", "withdrawn", "staff_recorded", "Patient asked to stop all messages");
    expect((await q<{ opted_out: boolean }>("select opted_out from patients where id = $1", [patient])).rows[0].opted_out).toBe(true);
    expect(await status("marketing", "email")).toBe("withdrawn");
    expect(await status("reminders", "sms")).toBe("withdrawn");
    await record(receptionist, "all_messages", "all", "granted", "patient_message", "Patient texted START on 2026-12-01");
    expect((await q<{ opted_out: boolean }>("select opted_out from patients where id = $1", [patient])).rows[0].opted_out).toBe(false);
    expect(await status("marketing", "email")).toBe("withdrawn");           // the old grant is NOT revived
    await record(receptionist, "marketing", "email", "granted", "online_form", "Ticked marketing box on website form");
    expect(await status("marketing", "email")).toBe("granted");
  });

  it("the overview lists the effective position per purpose and channel", async () => {
    const r = await asUser(dentist)(() => q<{ purpose: string; channel: string; status: string }>("select purpose, channel, status from public.patient_consent_overview($1) order by purpose, channel", [patient]));
    expect(r.rows).toEqual(expect.arrayContaining([{ purpose: "marketing", channel: "email", status: "granted" }, { purpose: "reminders", channel: "whatsapp", status: "withdrawn" }]));
  });

  it("a user from another practice cannot record or read consent for this patient", async () => {
    await expect(asUser(B.userId)(() => q("select public.record_consent($1,'marketing','email','withdrawn','staff_recorded')", [patient]))).rejects.toThrow(/no permission/);
    expect((await asUser(B.userId)(() => q("select 1 from consent_records where patient_id = $1", [patient]))).rows).toHaveLength(0);
  });

  it("imported contact details create no consent rows at all", async () => {
    const before = (await q<{ n: string }>("select count(*) as n from consent_records")).rows[0].n;
    await upsertSvc(A.practiceId, { first_name: "Kim", last_name: "Imported", source: "csv_import", mobile: "07700 900401", email: "kim@example.com" });
    expect((await q<{ n: string }>("select count(*) as n from consent_records")).rows[0].n).toBe(before);
  });
});

describe("leads and follow-up tasks", () => {
  let patient: string;
  beforeAll(async () => { patient = (await upsert(receptionist, A.practiceId, { first_name: "Liam", last_name: "Lead" })).patient_id; });

  it("created_by is forced to the caller; status changes maintain closed_at", async () => {
    const lead = (await asUser(receptionist)(() => q<{ id: string; created_by: string }>(
      "insert into leads (practice_id, patient_id, interest, source, assigned_to) values ($1,$2,'Check-up','phone',$3) returning id, created_by", [A.practiceId, patient, receptionist]))).rows[0];
    expect(lead.created_by).toBe(receptionist);
    await asUser(receptionist)(() => q("update leads set status = 'booked' where id = $1", [lead.id]));
    expect((await q<{ closed_at: string | null }>("select closed_at from leads where id = $1", [lead.id])).rows[0].closed_at).not.toBeNull();
    await asUser(receptionist)(() => q("update leads set status = 'contacted' where id = $1", [lead.id]));
    expect((await q<{ closed_at: string | null }>("select closed_at from leads where id = $1", [lead.id])).rows[0].closed_at).toBeNull();
    await asUser(receptionist)(() => q("insert into lead_activities (practice_id, lead_id, kind, body) values ($1,$2,'call','Left a voicemail')", [A.practiceId, lead.id]));
    await expect(asUser(receptionist)(() => q("update lead_activities set body = 'edited'"))).rejects.toThrow(/permission denied/);
    await expect(asUser(manager)(() => q("delete from lead_activities"))).rejects.toThrow(/permission denied/);
  });

  it("an assignee must have access to the practice", async () => {
    const outsider = await createUser(db, "outsider@example.com");
    await expect(asUser(receptionist)(() => q("insert into leads (practice_id, patient_id, assigned_to) values ($1,$2,$3)", [A.practiceId, patient, outsider]))).rejects.toThrow(/no access to this practice/);
    await expect(asUser(receptionist)(() => q("insert into follow_up_tasks (practice_id, patient_id, title, assigned_to) values ($1,$2,'x',$3)", [A.practiceId, patient, B.userId]))).rejects.toThrow(/no access to this practice/);
    await expect(asUser(receptionist)(() => q("insert into follow_up_tasks (practice_id, patient_id, title, assigned_to) values ($1,$2,'ok',$3)", [A.practiceId, patient, A.userId]))).resolves.toBeTruthy();   // organisation owner counts
  });

  it("tasks track completion and are idempotent through dedupe_key", async () => {
    const t = (await asUser(receptionist)(() => q<{ id: string }>("insert into follow_up_tasks (practice_id, patient_id, title, due_at, priority) values ($1,$2,'Call back about quote', now() + interval '1 day', 'high') returning id", [A.practiceId, patient]))).rows[0];
    await asUser(dentist)(() => q("update follow_up_tasks set status = 'done' where id = $1", [t.id]));
    const done = (await q<{ completed_by: string; completed_at: string }>("select completed_by, completed_at from follow_up_tasks where id = $1", [t.id])).rows[0];
    expect(done.completed_by).toBe(dentist);
    expect(done.completed_at).not.toBeNull();
    await asUser(dentist)(() => q("update follow_up_tasks set status = 'open' where id = $1", [t.id]));
    expect((await q<{ completed_by: string | null }>("select completed_by from follow_up_tasks where id = $1", [t.id])).rows[0].completed_by).toBeNull();

    await svc(() => q("insert into follow_up_tasks (practice_id, patient_id, title, dedupe_key) values ($1,$2,'Auto','k-1')", [A.practiceId, patient]));
    await expect(svc(() => q("insert into follow_up_tasks (practice_id, patient_id, title, dedupe_key) values ($1,$2,'Auto again','k-1')", [A.practiceId, patient]))).rejects.toThrow(/follow_up_tasks_dedupe|unique/i);
  });

  it("a lead or task cannot reference another practice's patient, and users cannot write other practices", async () => {
    const other = await upsertSvc(B.practiceId, { first_name: "Mo", last_name: "Other" });
    await expect(svc(() => q("insert into leads (practice_id, patient_id) values ($1,$2)", [A.practiceId, other.patient_id]))).rejects.toThrow(/foreign key|violates/i);
    await expect(svc(() => q("insert into follow_up_tasks (practice_id, patient_id, title) values ($1,$2,'x')", [A.practiceId, other.patient_id]))).rejects.toThrow(/foreign key|violates/i);
    await expect(asUser(receptionist)(() => q("insert into follow_up_tasks (practice_id, title) values ($1,'x')", [B.practiceId]))).rejects.toThrow(/row-level security/);
    expect((await asUser(B.userId)(() => q("select 1 from follow_up_tasks where practice_id = $1", [A.practiceId]))).rows).toHaveLength(0);
  });
});

describe("audit log", () => {
  const auditFor = (entityId: string) => q<{ action: string; actor_type: string; actor_user_id: string | null; metadata: Record<string, unknown> }>(
    "select action, actor_type, actor_user_id, metadata from audit_logs where entity_id = $1 order by created_at, id", [entityId]);

  it("records who changed what, never the values", async () => {
    const created = await upsert(receptionist, A.practiceId, { first_name: "Nadia", last_name: "Auditable", date_of_birth: "1990-01-01", mobile: "07700 900500" });
    await asUser(dentist)(() => q("update patients set last_name = 'Renamed', status = 'inactive' where id = $1", [created.patient_id]));
    const rows = (await auditFor(created.patient_id)).rows;
    expect(rows.map((r) => r.action)).toEqual(expect.arrayContaining(["patient.create", "patient.update"]));
    const update = rows.find((r) => r.action === "patient.update")!;
    expect(update).toMatchObject({ actor_type: "user", actor_user_id: dentist });
    expect(update.metadata.changed_fields).toEqual(expect.arrayContaining(["last_name", "status", "name"]));
    const all = JSON.stringify((await q("select metadata from audit_logs where practice_id = $1", [A.practiceId])).rows);
    for (const secret of ["Nadia", "Auditable", "Renamed", "1990-01-01", "07700 900500", "447700900500"]) expect(all).not.toContain(secret);
  });

  it("covers contacts, preferences, consent and membership changes", async () => {
    const p = await upsert(receptionist, A.practiceId, { first_name: "Omar", last_name: "Audit", mobile: "07700 900501" });
    await asUser(receptionist)(() => q("insert into patient_preferences (practice_id, patient_id, preferred_channel) values ($1,$2,'email')", [A.practiceId, p.patient_id]));
    await asUser(receptionist)(() => q("select public.record_consent($1,'reminders','email','granted','online_form','Ticked reminders box on form')", [p.patient_id]));
    const actions = (await q<{ action: string }>("select action from audit_logs where entity_id = $1 or metadata->>'patient_id' = $1::text", [p.patient_id])).rows.map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(["patient_contact.create", "patient_preferences.create", "consent.create"]));
    expect((await q("select 1 from audit_logs where action like 'member.%' and practice_id = $1", [A.practiceId])).rows.length).toBeGreaterThan(0);
  });

  it("ingestion is attributed to the system and the assistant's decisions to the AI", async () => {
    const m = await ingest(A.practiceId, "447700900502", "I need a check-up", null);
    const created = (await auditFor(m.patient_id)).rows.find((r) => r.action === "patient.create")!;
    expect(created).toMatchObject({ actor_type: "system", actor_user_id: null, metadata: { source: "whatsapp" } });
    await svc(() => q("select public.apply_ai_decision($1,$2,$3,'Hello','{}'::jsonb,null,null,null,'{\"customer_name\":\"Pat Audit\",\"service_name\":\"Check-up\",\"preferred_date\":\"2027-01-10\",\"preferred_time\":\"10:00\"}'::jsonb)", [A.practiceId, m.conversation_id, m.message_id]));
    const rows = (await auditFor(m.patient_id)).rows;
    expect(rows.find((r) => r.action === "patient.update" && r.actor_type === "ai")).toBeTruthy();
  });

  it("is immutable for everyone, including the server, and cannot be truncated", async () => {
    await expect(svc(() => q("update audit_logs set action = 'x.y.z'"))).rejects.toThrow(/append-only/);
    await expect(svc(() => q("delete from audit_logs"))).rejects.toThrow(/append-only/);
    await expect(svc(() => q("truncate audit_logs"))).rejects.toThrow(/append-only/);
    await expect(asUser(A.userId)(() => q("delete from audit_logs"))).rejects.toThrow(/permission denied/);
    await expect(asUser(A.userId)(() => q("insert into audit_logs (practice_id, actor_type, action, entity_type) values ($1,'user','patient.view','patient')", [A.practiceId]))).rejects.toThrow(/permission denied/);
  });

  it("is readable only with audit.view and only for your own practice", async () => {
    expect((await asUser(manager)(() => q("select 1 from audit_logs where practice_id = $1", [A.practiceId]))).rows.length).toBeGreaterThan(0);
    expect((await asUser(A.userId)(() => q("select 1 from audit_logs where practice_id = $1", [A.practiceId]))).rows.length).toBeGreaterThan(0);
    for (const u of [dentist, receptionist, adminStaff]) expect((await asUser(u)(() => q("select 1 from audit_logs"))).rows, u).toHaveLength(0);
    expect((await asUser(B.userId)(() => q("select 1 from audit_logs where practice_id = $1", [A.practiceId]))).rows).toHaveLength(0);
  });

  it("record_audit_event logs views and exports for the caller only, with a closed action list", async () => {
    const p = await upsert(receptionist, A.practiceId, { first_name: "Pia", last_name: "Viewed" });
    await asUser(receptionist)(() => q("select public.record_audit_event($1,'patient.view','patient',$2)", [A.practiceId, p.patient_id]));
    const row = (await q<{ actor_user_id: string; actor_type: string }>("select actor_user_id, actor_type from audit_logs where action = 'patient.view' and entity_id = $1", [p.patient_id])).rows[0];
    expect(row).toEqual({ actor_user_id: receptionist, actor_type: "user" });
    await expect(asUser(receptionist)(() => q("select public.record_audit_event($1,'patient.delete','patient',$2)", [A.practiceId, p.patient_id]))).rejects.toThrow(/unsupported/);
    await expect(asUser(B.userId)(() => q("select public.record_audit_event($1,'patient.view','patient',$2)", [A.practiceId, p.patient_id]))).rejects.toThrow(/no permission/);
    await expect(as(db, { kind: "anon" }, () => q("select public.record_audit_event($1,'patient.view','patient',$2)", [A.practiceId, p.patient_id]))).rejects.toThrow(/permission denied/);
  });
});

describe("WhatsApp ingestion never duplicates a known patient", () => {
  it("a new number creates one enquiry patient, one contact and one lead; later messages add nothing", async () => {
    const first = await ingest(A.practiceId, "447700900600", "Hi", "Rita Whats");
    expect(first.patient_created).toBe(true);
    const again = await ingest(A.practiceId, "447700900600", "Hi again");
    expect(again.patient_id).toBe(first.patient_id);
    expect(again.patient_created).toBe(false);
    const p = (await q<{ status: string; source: string; name: string }>("select status, source, name from patients where id = $1", [first.patient_id])).rows[0];
    expect(p).toEqual({ status: "enquiry", source: "whatsapp", name: "Rita Whats" });
    expect((await q("select 1 from patient_contacts where patient_id = $1 and kind = 'mobile' and source = 'whatsapp'", [first.patient_id])).rows).toHaveLength(1);
    expect((await q("select 1 from leads where patient_id = $1", [first.patient_id])).rows).toHaveLength(1);
  });

  it("attaches the WhatsApp number to the ONE existing patient who has it as a phone contact", async () => {
    const known = await upsert(receptionist, A.practiceId, { first_name: "Sam", last_name: "Known", mobile: "07700 900601" });
    const m = await ingest(A.practiceId, "447700900601", "Hello, it's Sam", "Sammy WA");
    expect(m.patient_id).toBe(known.patient_id);
    expect(m.patient_created).toBe(false);
    const p = (await q<{ wa_id: string; name: string; status: string }>("select wa_id, name, status from patients where id = $1", [known.patient_id])).rows[0];
    expect(p).toEqual({ wa_id: "447700900601", name: "Sam Known", status: "active" });          // structured name kept
    expect((await q("select 1 from patients where practice_id = $1 and wa_id = '447700900601'", [A.practiceId])).rows).toHaveLength(1);
    expect((await q("select 1 from leads where patient_id = $1", [known.patient_id])).rows).toHaveLength(0);   // a known patient is not a new enquiry
    expect((await q("select 1 from conversations where patient_id = $1", [known.patient_id])).rows).toHaveLength(1);
  });

  it("does NOT guess when two patients share the number: a new enquiry is created instead", async () => {
    const one = await upsert(receptionist, A.practiceId, { first_name: "Tina", last_name: "Family", mobile: "07700 900602" });
    const two = await upsert(receptionist, A.practiceId, { first_name: "Tom", last_name: "Family", mobile: "07700 900602" });
    const m = await ingest(A.practiceId, "447700900602");
    expect([one.patient_id, two.patient_id]).not.toContain(m.patient_id);
    expect(m.patient_created).toBe(true);
    expect((await q("select 1 from patients where id = any($1::uuid[]) and wa_id is not null", [[one.patient_id, two.patient_id]])).rows).toHaveLength(0);
  });

  it("does not link to an archived patient or to one already bound to another WhatsApp number", async () => {
    const archived = await upsert(receptionist, A.practiceId, { first_name: "Ursula", last_name: "Archived", mobile: "07700 900603" });
    await asUser(manager)(() => q("update patients set status = 'archived' where id = $1", [archived.patient_id]));
    const m1 = await ingest(A.practiceId, "447700900603");
    expect(m1.patient_id).not.toBe(archived.patient_id);
    const bound = await ingest(A.practiceId, "447700900604");
    await asUser(receptionist)(() => q("insert into patient_contacts (practice_id, patient_id, kind, value) values ($1,$2,'phone','07700 900605')", [A.practiceId, bound.patient_id]));
    const m2 = await ingest(A.practiceId, "447700900605");
    expect(m2.patient_id).not.toBe(bound.patient_id);
  });

  it("matching is practice-scoped: another practice's patient with the same number is never touched", async () => {
    const inB = await upsertSvc(B.practiceId, { first_name: "Vic", last_name: "Practice B", mobile: "07700 900606" });
    const m = await ingest(A.practiceId, "447700900606");
    expect(m.patient_id).not.toBe(inB.patient_id);
    expect((await q<{ wa_id: string | null }>("select wa_id from patients where id = $1", [inB.patient_id])).rows[0].wa_id).toBeNull();
  });

  it("a duplicate webhook event creates nothing", async () => {
    const eventId = `evt-${randomUUID()}`;
    const args = [A.practiceId, eventId, "447700900607", "Wes", `wamid.${randomUUID()}`, "text", "x", new Date().toISOString(), "{}"];
    const call = () => svc(() => q<{ r: { duplicate: boolean } }>("select public.ingest_inbound_message($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb) as r", args));
    expect((await call()).rows[0].r.duplicate).toBe(false);
    expect((await call()).rows[0].r.duplicate).toBe(true);
    expect((await q("select 1 from patients where practice_id = $1 and wa_id = '447700900607'", [A.practiceId])).rows).toHaveLength(1);
  });
});

describe("assistant decisions create staff work, once", () => {
  it("a handover and an appointment request each create one task; replays create none", async () => {
    const m = await ingest(A.practiceId, "447700900700", "I have a toothache");
    const args = [A.practiceId, m.conversation_id, m.message_id, "We have passed this to the team.", "{}", null, "clinical_concern", "toothache", null];
    const apply = () => svc(() => q<{ r: { duplicate: boolean; handoff_id: string } }>("select public.apply_ai_decision($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9) as r", args));
    const first = (await apply()).rows[0].r;
    expect(first.duplicate).toBe(false);
    expect((await apply()).rows[0].r.duplicate).toBe(true);
    const tasks = (await q<{ title: string; kind: string; priority: string }>("select title, kind, priority from follow_up_tasks where patient_id = $1", [m.patient_id])).rows;
    expect(tasks).toEqual([{ title: "Reply to patient: clinical concern", kind: "handover", priority: "normal" }]);
    expect(JSON.stringify(tasks)).not.toMatch(/toothache/);       // clinical detail is not copied into the task
  });

  it("urgent handovers create a high-priority task", async () => {
    const m = await ingest(A.practiceId, "447700900701", "urgent");
    await svc(() => q("select public.apply_ai_decision($1,$2,$3,'x','{}'::jsonb,null,'urgent_clinical','x',null)", [A.practiceId, m.conversation_id, m.message_id]));
    expect((await q<{ priority: string }>("select priority from follow_up_tasks where patient_id = $1", [m.patient_id])).rows[0].priority).toBe("high");
  });

  it("an appointment request creates a task and records activity on the open enquiry", async () => {
    const m = await ingest(A.practiceId, "447700900702", "Can I book a check-up?");
    const appt = { customer_name: "Quinn Booker", service_name: "Check-up", preferred_date: "2027-02-01", preferred_time: "10:00" };
    await svc(() => q("select public.apply_ai_decision($1,$2,$3,'Thanks','{}'::jsonb,null,null,null,$4::jsonb)", [A.practiceId, m.conversation_id, m.message_id, JSON.stringify(appt)]));
    expect((await q<{ title: string }>("select title from follow_up_tasks where patient_id = $1", [m.patient_id])).rows).toEqual([{ title: "Confirm appointment request: Check-up" }]);
    const lead = (await q<{ id: string; interest: string }>("select id, interest from leads where patient_id = $1", [m.patient_id])).rows[0];
    expect(lead.interest).toBe("Check-up");
    expect((await q("select 1 from lead_activities where lead_id = $1 and kind = 'appointment_request'", [lead.id])).rows).toHaveLength(1);
  });
});

describe("search_patients", () => {
  let target: string;
  beforeAll(async () => {
    target = (await upsert(receptionist, A.practiceId, {
      first_name: "Zoe", last_name: "Searchable", date_of_birth: "1992-07-14", mobile: "07700 900800", email: "zoe.search@example.com",
      source: "pms_sync", external_system: "dentally", external_id: "D-777",
    })).patient_id;
    await upsert(receptionist, A.practiceId, { first_name: "Zachary", last_name: "Searchwell" });
    await upsertSvc(B.practiceId, { first_name: "Zoe", last_name: "Searchable" });
  });
  const search = (user: string, query: string | null, practice = A.practiceId, status: string | null = null) =>
    asUser(user)(async () => (await q<{ id: string; display_name: string }>("select id, display_name from public.search_patients($1,$2,$3)", [practice, query, status])).rows);

  it("finds by name fragments, case-insensitively, best prefix match first", async () => {
    expect((await search(receptionist, "searchable")).map((r) => r.id)).toEqual([target]);
    expect((await search(receptionist, "ZOE SEARCH")).map((r) => r.id)).toContain(target);
    const rows = await search(receptionist, "z");
    expect(rows.length).toBeGreaterThanOrEqual(2);
  });

  it("finds by phone in any format, email, date of birth and external id", async () => {
    for (const term of ["07700 900800", "+44 7700 900800", "900800", "zoe.search@", "1992-07-14", "d-777"]) {
      expect((await search(dentist, term)).map((r) => r.id), term).toContain(target);
    }
  });

  it("treats LIKE wildcards literally and returns everything for an empty query", async () => {
    expect(await search(receptionist, "%")).toEqual([]);
    expect(await search(receptionist, "_")).toEqual([]);
    expect((await search(receptionist, null)).length).toBeGreaterThan(5);
  });

  it("hides archived patients unless asked, and never crosses practices", async () => {
    await asUser(manager)(() => q("update patients set status = 'archived' where id = $1", [target]));
    expect((await search(receptionist, "searchable")).map((r) => r.id)).not.toContain(target);
    expect((await search(receptionist, "searchable", A.practiceId, "archived")).map((r) => r.id)).toContain(target);
    await asUser(manager)(() => q("update patients set status = 'active' where id = $1", [target]));
    const fromB = await search(B.userId, "searchable", A.practiceId);
    expect(fromB).toEqual([]);                                   // user B asking about practice A sees nothing
    expect((await search(B.userId, "searchable", B.practiceId)).map((r) => r.id)).not.toContain(target);
  });

  it("limits and pages results", async () => {
    const page = await asUser(receptionist)(() => q("select id from public.search_patients($1, null, null, 2, 0)", [A.practiceId]));
    expect(page.rows).toHaveLength(2);
    const next = await asUser(receptionist)(() => q("select id from public.search_patients($1, null, null, 2, 2)", [A.practiceId]));
    expect(next.rows.map((r) => r.id)).not.toEqual(page.rows.map((r) => r.id));
  });
});

describe("patient_timeline", () => {
  it("combines messages, enquiry, tasks, consent and requests newest first, within RLS", async () => {
    const m = await ingest(A.practiceId, "447700900900", "Hello, I would like a check-up");
    await svc(() => q("select public.apply_ai_decision($1,$2,$3,'Thanks','{}'::jsonb,null,null,null,$4::jsonb)", [A.practiceId, m.conversation_id, m.message_id, JSON.stringify({ customer_name: "Tim Line", service_name: "Check-up", preferred_date: "2027-03-01", preferred_time: "09:00" })]));
    await asUser(receptionist)(() => q("select public.record_consent($1,'reminders','whatsapp','granted','patient_message','Replied YES')", [m.patient_id]));
    const rows = (await asUser(dentist)(() => q<{ occurred_at: string; kind: string }>("select occurred_at, kind from public.patient_timeline($1, 50)", [m.patient_id]))).rows;
    const kinds = rows.map((r) => r.kind);
    expect(kinds).toEqual(expect.arrayContaining(["patient_created", "message_in", "message_out", "lead", "lead_activity", "appointment_request", "task_created", "consent"]));
    const times = rows.map((r) => new Date(r.occurred_at).getTime());
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    expect((await asUser(B.userId)(() => q("select 1 from public.patient_timeline($1, 50)", [m.patient_id]))).rows).toHaveLength(0);
  });

  it("pages with limit and offset in a stable order, even when events share a timestamp", async () => {
    const m = await ingest(A.practiceId, "447700900901");
    const page = (offset: number) => asUser(manager)(() => q<{ ref_id: string; kind: string }>("select ref_id, kind from public.patient_timeline($1, 2, $2)", [m.patient_id, offset]));
    const all = (await asUser(manager)(() => q<{ ref_id: string }>("select ref_id from public.patient_timeline($1, 50)", [m.patient_id]))).rows;
    expect(all.length).toBeGreaterThanOrEqual(3);
    const paged = [...(await page(0)).rows, ...(await page(2)).rows];
    expect(paged.map((r) => r.ref_id)).toEqual(all.slice(0, paged.length).map((r) => r.ref_id));
    expect(new Set(paged.map((r) => r.ref_id)).size).toBe(paged.length);
  });
});

describe("subject rights: export and erasure", () => {
  let patient: string; let conv: string;
  const wa = "447700901000";
  beforeAll(async () => {
    const m = await ingest(A.practiceId, wa, "My details are private", "Erin Erase");
    patient = m.patient_id; conv = m.conversation_id;
    await asUser(receptionist)(() => q("update patients set first_name = 'Erin', last_name = 'Erase' where id = $1", [patient]));
    await asUser(receptionist)(() => q("select public.record_consent($1,'marketing','email','granted','signed_form','Signed form 12')", [patient]));
    await svc(() => q("select public.apply_ai_decision($1,$2,$3,'ok','{}'::jsonb,null,'clinical_concern','x',null)", [A.practiceId, conv, m.message_id]));
  });

  it("only managers and owners can export or erase", async () => {
    for (const u of [dentist, receptionist, adminStaff]) {
      await expect(asUser(u)(() => q("select public.export_patient_data($1)", [patient]))).rejects.toThrow(/no permission/);
      await expect(asUser(u)(() => q("select public.erase_patient($1,'patient_request')", [patient]))).rejects.toThrow(/no permission/);
    }
    await expect(asUser(B.userId)(() => q("select public.export_patient_data($1)", [patient]))).rejects.toThrow(/no permission/);
    await expect(asUser(B.userId)(() => q("select public.erase_patient($1,'other')", [patient]))).rejects.toThrow(/no permission/);
  });

  it("exports everything held about the patient and logs the export", async () => {
    const r = await asUser(manager)(() => q<{ d: Record<string, unknown> & { patient: { name: string }; conversations: { messages: { body: string }[] }[]; consent_records: unknown[]; contacts: unknown[] } }>("select public.export_patient_data($1) as d", [patient]));
    const d = r.rows[0].d;
    expect(d.patient.name).toBe("Erin Erase");
    expect(d.conversations[0].messages[0].body).toBe("My details are private");
    expect(d.consent_records).toHaveLength(1);
    expect(d.contacts).toHaveLength(1);
    expect(d).not.toHaveProperty("patient.search_text");
    expect((await q("select 1 from audit_logs where action = 'patient.export' and entity_id = $1", [patient])).rows.length).toBeGreaterThan(0);
  });

  it("erases the patient and all linked data, raw webhook payloads and queued jobs; keeps an audit entry without content", async () => {
    const other = await ingest(A.practiceId, "447700901001", "Someone else");
    expect((await q("select 1 from webhook_events where payload::text like '%' || $1 || '%'", [wa])).rows.length).toBeGreaterThan(0);
    const r = await asUser(manager)(() => q<{ r: { erased: boolean; messages: number } }>("select public.erase_patient($1,'patient_request') as r", [patient]));
    expect(r.rows[0].r.erased).toBe(true);
    for (const t of ["patients", "patient_contacts", "consent_records", "conversations", "leads", "follow_up_tasks", "handoffs"]) {
      const col = t === "patients" ? "id" : "patient_id";
      if (t === "handoffs") expect((await q("select 1 from handoffs where conversation_id = $1", [conv])).rows).toHaveLength(0);
      else expect((await q(`select 1 from ${t} where ${col} = $1`, [patient])).rows, t).toHaveLength(0);
    }
    expect((await q("select 1 from messages where conversation_id = $1", [conv])).rows).toHaveLength(0);
    expect((await q("select 1 from webhook_events where payload::text like '%' || $1 || '%'", [wa])).rows).toHaveLength(0);
    expect((await q("select 1 from patients where id = $1", [other.patient_id])).rows).toHaveLength(1);   // others untouched
    const audit = (await q<{ metadata: Record<string, unknown> }>("select metadata from audit_logs where action = 'patient.erase' and entity_id = $1", [patient])).rows;
    expect(audit).toHaveLength(1);
    expect(audit[0].metadata).toMatchObject({ reason: "patient_request" });
    expect(JSON.stringify((await q("select metadata from audit_logs where entity_id = $1", [patient])).rows)).not.toMatch(/Erin|Erase|private/);
  });

  it("rejects an invalid reason and a missing patient", async () => {
    const p = await upsert(manager, A.practiceId, { first_name: "Reason", last_name: "Check" });
    await expect(asUser(manager)(() => q("select public.erase_patient($1,'because')", [p.patient_id]))).rejects.toThrow(/invalid reason/);
    await expect(asUser(manager)(() => q("select public.erase_patient($1,'other')", [randomUUID()]))).rejects.toThrow(/no permission/);
  });
});

describe("match reviews", () => {
  let existing: string;
  const queue = (incoming: Record<string, unknown> | null, candidates: unknown[], practice = A.practiceId) =>
    svc(async () => (await q<{ id: string }>("insert into patient_match_reviews (practice_id, source, incoming, candidates) values ($1,'csv_import',$2::jsonb,$3::jsonb) returning id", [practice, incoming ? JSON.stringify(incoming) : null, JSON.stringify(candidates)])).rows[0].id);
  const resolve = (user: string, id: string, action: string, patient: string | null = null) =>
    asUser(user)(async () => (await q<{ r: Record<string, unknown> }>("select public.resolve_patient_match_review($1,$2,$3) as r", [id, action, patient])).rows[0].r);

  beforeAll(async () => { existing = (await upsert(receptionist, A.practiceId, { first_name: "Reviewed", last_name: "Person" })).patient_id; });

  it("users cannot create or edit reviews directly; they can read their own practice's", async () => {
    await expect(asUser(manager)(() => q("insert into patient_match_reviews (practice_id, source, incoming) values ($1,'csv_import','{}')", [A.practiceId]))).rejects.toThrow(/permission denied/);
    const id = await queue({ first_name: "Reviewed" }, [{ patient_id: existing, score: 70, reasons: ["name"] }]);
    expect((await asUser(receptionist)(() => q("select 1 from patient_match_reviews where id = $1", [id]))).rows).toHaveLength(1);
    expect((await asUser(B.userId)(() => q("select 1 from patient_match_reviews where id = $1", [id]))).rows).toHaveLength(0);
    await expect(asUser(manager)(() => q("update patient_match_reviews set status = 'dismissed'"))).rejects.toThrow(/permission denied/);
  });

  it("link fills blanks only, reports conflicts, and clears the stored record", async () => {
    const id = await queue({ first_name: "Reviewed", last_name: "Persona", date_of_birth: "1980-02-02", email: "reviewed@example.com", source: "csv_import" }, [{ patient_id: existing, score: 80, reasons: ["name"] }]);
    const r = await resolve(receptionist, id, "link", existing);
    expect(r).toMatchObject({ action: "link", patient_id: existing, conflicts: ["last_name"] });
    expect((await q<{ last_name: string; date_of_birth: string }>("select last_name, date_of_birth::text from patients where id = $1", [existing])).rows[0]).toEqual({ last_name: "Person", date_of_birth: "1980-02-02" });
    const row = (await q<{ status: string; incoming: unknown; resolved_patient_id: string; resolved_by: string }>("select status, incoming, resolved_patient_id, resolved_by from patient_match_reviews where id = $1", [id])).rows[0];
    expect(row).toEqual({ status: "linked", incoming: null, resolved_patient_id: existing, resolved_by: receptionist });
  });

  it("link must name one of the candidates; create makes a new patient; dismiss changes nothing", async () => {
    const stranger = (await upsert(receptionist, A.practiceId, { first_name: "Not", last_name: "Candidate" })).patient_id;
    const id = await queue({ first_name: "Carla", last_name: "Created", source: "csv_import", mobile: "07700 901100" }, [{ patient_id: existing, score: 60, reasons: ["phone"] }]);
    await expect(resolve(receptionist, id, "link", stranger)).rejects.toThrow(/not one of this review/);
    await expect(resolve(receptionist, id, "link", null)).rejects.toThrow(/not one of this review/);
    await expect(resolve(receptionist, id, "merge")).rejects.toThrow(/invalid action/);
    const created = await resolve(receptionist, id, "create");
    expect(created.created).toBe(true);
    expect((await q<{ source: string }>("select source from patients where id = $1", [created.patient_id])).rows[0].source).toBe("csv_import");
    await expect(resolve(receptionist, id, "dismiss")).rejects.toThrow(/already been resolved/);

    const before = (await q<{ n: string }>("select count(*) as n from patients where practice_id = $1", [A.practiceId])).rows[0].n;
    const id2 = await queue({ first_name: "Dismissed", last_name: "Person" }, [{ patient_id: existing, score: 50, reasons: [] }]);
    expect((await resolve(receptionist, id2, "dismiss")).action).toBe("dismiss");
    expect((await q<{ n: string }>("select count(*) as n from patients where practice_id = $1", [A.practiceId])).rows[0].n).toBe(before);
  });

  it("another practice's user cannot resolve it; a pending review must carry its incoming record", async () => {
    const id = await queue({ first_name: "Guarded" }, [{ patient_id: existing, score: 50, reasons: [] }]);
    await expect(resolve(B.userId, id, "dismiss")).rejects.toThrow(/no permission/);
    await expect(svc(() => q("insert into patient_match_reviews (practice_id, source, incoming) values ($1,'csv_import',null)", [A.practiceId]))).rejects.toThrow(/review_pending_has_incoming/);
  });
});

describe("retention keeps CRM records", () => {
  it("purges only abandoned WhatsApp enquiries; staff-created, imported and consented patients survive", async () => {
    const manual = await upsert(receptionist, A.practiceId, { first_name: "Keep", last_name: "Manual" });
    const imported = await upsertSvc(A.practiceId, { first_name: "Keep", last_name: "Imported", source: "csv_import" });
    const abandoned = await ingest(A.practiceId, "447700901200");
    const consented = await ingest(A.practiceId, "447700901201");
    await asUser(receptionist)(() => q("select public.record_consent($1,'reminders','whatsapp','granted','patient_message','Replied YES')", [consented.patient_id]));
    await svc(() => q("update leads set status = 'closed' where patient_id = any($1::uuid[])", [[abandoned.patient_id, consented.patient_id]]));
    await q("update practice_settings set data_retention_days = 30 where practice_id = $1", [A.practiceId]);
    await q("update conversations set last_message_at = now() - interval '90 days' where patient_id = any($1::uuid[])", [[abandoned.patient_id, consented.patient_id]]);
    await svc(() => q("select public.purge_expired_data()"));
    const alive = async (id: string) => (await q("select 1 from patients where id = $1", [id])).rows.length === 1;
    expect(await alive(manual.patient_id)).toBe(true);
    expect(await alive(imported.patient_id)).toBe(true);
    expect(await alive(consented.patient_id)).toBe(true);
    expect(await alive(abandoned.patient_id)).toBe(false);
  });
});

describe("tenant isolation of CRM tables", () => {
  const tables = ["patients", "patient_contacts", "patient_preferences", "patient_external_ids", "consent_records", "leads", "lead_activities", "follow_up_tasks", "patient_match_reviews"];
  it("a practice-B user sees no practice-A rows in any CRM table", async () => {
    for (const t of tables) {
      const r = await asUser(B.userId)(() => q(`select 1 from ${t} where practice_id = $1`, [A.practiceId]));
      expect(r.rows, t).toHaveLength(0);
    }
  });
  it("anonymous users have no access to any CRM table", async () => {
    for (const t of [...tables, "audit_logs"]) {
      await expect(as(db, { kind: "anon" }, () => q(`select * from ${t}`)), t).rejects.toThrow(/permission denied/);
    }
  });
  it("search, timeline and consent functions are closed to anonymous callers", async () => {
    await expect(as(db, { kind: "anon" }, () => q("select * from public.search_patients($1)", [A.practiceId]))).rejects.toThrow(/permission denied/);
    await expect(as(db, { kind: "anon" }, () => q("select * from public.patient_timeline($1)", [randomUUID()]))).rejects.toThrow(/permission denied/);
    await expect(as(db, { kind: "anon" }, () => q("select public.consent_status($1,'marketing','email')", [randomUUID()]))).rejects.toThrow(/permission denied/);
    await expect(as(db, { kind: "anon" }, () => q("select public.erase_patient($1,'other')", [randomUUID()]))).rejects.toThrow(/permission denied/);
  });
});
