import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { randomUUID } from "node:crypto";
import { as, createMember, createPracticeWithOwner, createTestDb, type TestPractice } from "../helpers/pg";

/**
 * The documents hub against the real migrations: clinical gating, tenancy, soft deletion,
 * storage cleanup and the download audit trail. All data is synthetic; no real files exist.
 */
let db: PGlite;
let A: TestPractice; let B: TestPractice;
let manager: string; let receptionist: string; let dentist: string; let adminStaff: string;
let patientA: string; let patientB: string;

const asUser = (id: string) => <T,>(fn: () => Promise<T>) => as(db, { kind: "user", id }, fn);
const svc = <T,>(fn: () => Promise<T>) => as(db, { kind: "service" }, fn);
const q = <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params: unknown[] = []) => db.query<T>(sql, params);

async function newPatient(practice: string, email: string) {
  return (await svc(() => q<{ r: { patient_id: string } }>(
    "select public.ingest_inbound_email($1,$2,$3,'Pat Synthetic','Hi',$4,'Hello',now(),'{}'::jsonb) as r",
    [practice, `evt-${randomUUID()}`, email, `<${randomUUID()}@x>`]))).rows[0].r.patient_id;
}

/** Insert a document the way a route does: as the signed-in user, through RLS. */
const upload = (user: string, practice: string, over: Record<string, unknown> = {}) =>
  asUser(user)(async () => (await q<{ id: string }>(
    `insert into documents (practice_id, patient_id, category, title, file_name, mime_type, storage_path, status, size_bytes)
     values ($1,$2,$3,$4,'scan.pdf','application/pdf',$5,$6,$7) returning id`,
    [practice, over.patient === undefined ? patientA : over.patient, over.category ?? "consent_form",
     over.title ?? "Consent form", over.path ?? `${practice}/${randomUUID()}.pdf`,
     over.status ?? "ready", over.size === undefined ? 1024 : over.size])).rows[0].id);

const visible = (user: string, id: string) =>
  asUser(user)(async () => (await q("select id from documents where id = $1", [id])).rows.length);
const deleteDoc = (user: string, id: string, reason: string | null = "No longer needed") =>
  asUser(user)(() => q("select public.delete_document($1,$2)", [id, reason]));

beforeAll(async () => {
  db = await createTestDb();
  A = await createPracticeWithOwner(db, "Elm Street Dental");
  B = await createPracticeWithOwner(db, "Riverside Dental Care");
  const ctx = { practiceId: A.practiceId, managerUserId: A.userId };
  manager = await createMember(db, ctx, "practice_manager");
  receptionist = await createMember(db, ctx, "receptionist");
  dentist = await createMember(db, ctx, "dentist");
  adminStaff = await createMember(db, ctx, "admin_staff");
  patientA = await newPatient(A.practiceId, "docs.a@example.com");
  patientB = await newPatient(B.practiceId, "docs.b@example.com");
});
afterAll(async () => { await db.close(); });

describe("clinical gating", () => {
  it("the category decides whether a document is clinical: a user cannot declare otherwise", async () => {
    const id = await upload(dentist, A.practiceId, { category: "radiograph", title: "Bitewing" });
    expect((await q<{ is_clinical: boolean }>("select is_clinical from documents where id = $1", [id])).rows[0].is_clinical).toBe(true);
    await asUser(dentist)(() => q("update documents set is_clinical = false where id = $1", [id])).catch(() => null);
    expect((await q<{ is_clinical: boolean }>("select is_clinical from documents where id = $1", [id])).rows[0].is_clinical).toBe(true);
    const admin = await upload(receptionist, A.practiceId, { category: "invoice", title: "Invoice" });
    expect((await q<{ is_clinical: boolean }>("select is_clinical from documents where id = $1", [admin])).rows[0].is_clinical).toBe(false);
  });

  it("only people with documents.clinical can upload or read clinical documents", async () => {
    const clinical = await upload(dentist, A.practiceId, { category: "treatment_plan", title: "Plan" });
    for (const u of [receptionist, adminStaff]) {
      expect(await visible(u, clinical)).toBe(0);
      await expect(upload(u, A.practiceId, { category: "radiograph" })).rejects.toThrow();
    }
    for (const u of [dentist, manager, A.userId]) expect(await visible(u, clinical)).toBe(1);
  });

  it("administrative documents are visible to everyone who may see documents", async () => {
    const id = await upload(receptionist, A.practiceId, { category: "consent_form" });
    for (const u of [receptionist, adminStaff, dentist, manager]) expect(await visible(u, id)).toBe(1);
  });

  it("a non-clinical document cannot be recategorised as clinical by someone without the permission", async () => {
    const id = await upload(receptionist, A.practiceId, { category: "correspondence" });
    await expect(asUser(receptionist)(() => q("update documents set category = 'radiograph' where id = $1", [id]))).rejects.toThrow();
    await asUser(dentist)(() => q("update documents set category = 'radiograph' where id = $1", [id]));
    expect((await q<{ is_clinical: boolean }>("select is_clinical from documents where id = $1", [id])).rows[0].is_clinical).toBe(true);
    expect(await visible(receptionist, id)).toBe(0);
  });
});

describe("tenancy and immutable fields", () => {
  it("another practice can neither see nor create documents here", async () => {
    const id = await upload(receptionist, A.practiceId);
    expect(await visible(B.userId, id)).toBe(0);
    await expect(upload(B.userId, A.practiceId)).rejects.toThrow();
    await expect(upload(B.userId, B.practiceId, { patient: patientA })).rejects.toThrow();   // patient of practice A
  });

  it("the practice, patient, storage path and source can never be changed", async () => {
    const id = await upload(manager, A.practiceId);
    for (const sql of [
      "update documents set practice_id = $2 where id = $1",
      "update documents set patient_id = $2 where id = $1",
      "update documents set storage_path = 'elsewhere/x.pdf' where id = $1",
      "update documents set source = 'generated' where id = $1",
    ]) {
      await expect(asUser(manager)(() => q(sql, [id, B.practiceId]))).rejects.toThrow();
    }
    await asUser(manager)(() => q("update documents set title = 'Renamed' where id = $1", [id]));
    expect((await q<{ title: string }>("select title from documents where id = $1", [id])).rows[0].title).toBe("Renamed");
  });

  it("a document without a patient must be a practice document, and a storage path is never reused", async () => {
    await expect(upload(manager, A.practiceId, { patient: null, category: "invoice" })).rejects.toThrow();
    const ok = await upload(manager, A.practiceId, { patient: null, category: "practice_document", title: "Fire policy" });
    expect(ok).toBeTruthy();
    const path = `${A.practiceId}/${randomUUID()}.pdf`;
    await upload(manager, A.practiceId, { path });
    await expect(upload(manager, A.practiceId, { path })).rejects.toThrow();
  });

  it("a document that is still uploading must have no size, and a ready one must have one", async () => {
    await expect(upload(manager, A.practiceId, { status: "ready", size: null })).rejects.toThrow();
    const pending = await upload(manager, A.practiceId, { status: "pending", size: null });
    await asUser(manager)(() => q("update documents set status = 'ready', size_bytes = 2048 where id = $1", [pending]));
    expect((await q<{ status: string }>("select status from documents where id = $1", [pending])).rows[0].status).toBe("ready");
    await expect(upload(manager, A.practiceId, { size: 26214401 })).rejects.toThrow();     // over 25 MB
  });
});

describe("deleting", () => {
  it("soft-deletes, hides the row, keeps a tombstone and queues the file for removal", async () => {
    const id = await upload(receptionist, A.practiceId, { title: "To remove" });
    const path = (await q<{ storage_path: string }>("select storage_path from documents where id = $1", [id])).rows[0].storage_path;
    await deleteDoc(receptionist, id);
    expect(await visible(receptionist, id)).toBe(0);
    const row = (await q<{ deleted_by: string; delete_reason: string; title: string }>("select deleted_by, delete_reason, title from documents where id = $1", [id])).rows[0];
    expect(row).toMatchObject({ deleted_by: receptionist, delete_reason: "No longer needed", title: "To remove" });
    expect((await q<{ reason: string }>("select reason from storage_deletions where storage_path = $1", [path])).rows[0].reason).toBe("deleted");
    await expect(deleteDoc(receptionist, id)).rejects.toThrow();            // twice is refused
  });

  it("you can delete your own; a manager can delete anyone's; another member cannot", async () => {
    const theirs = await upload(adminStaff, A.practiceId);
    await expect(deleteDoc(receptionist, theirs)).rejects.toThrow(/cannot delete/);
    await deleteDoc(manager, theirs);
    const clinical = await upload(dentist, A.practiceId, { category: "radiograph" });
    await expect(deleteDoc(receptionist, clinical)).rejects.toThrow();
    await deleteDoc(dentist, clinical);
  });

  it("users can never hard-delete a document or touch the storage queue", async () => {
    const id = await upload(manager, A.practiceId);
    const gone = await asUser(manager)(() => q("delete from documents where id = $1", [id])).catch(() => null);
    expect(gone === null || gone.affectedRows === 0).toBe(true);
    expect((await q("select 1 from documents where id = $1", [id])).rows).toHaveLength(1);
    await expect(asUser(manager)(() => q("select 1 from storage_deletions"))).rejects.toThrow(/permission denied/);
    await expect(asUser(manager)(() => q("insert into storage_deletions (storage_path, reason) values ('x','deleted')"))).rejects.toThrow();
  });

  it("erasing a patient removes their documents and queues every file", async () => {
    const patient = await newPatient(A.practiceId, "docs.erase@example.com");
    const ids = [await upload(manager, A.practiceId, { patient }), await upload(dentist, A.practiceId, { patient, category: "radiograph" })];
    const paths = (await q<{ storage_path: string }>("select storage_path from documents where patient_id = $1", [patient])).rows.map((r) => r.storage_path);
    expect(paths).toHaveLength(2);
    await asUser(manager)(() => q("select public.erase_patient($1,'patient_request')", [patient]));
    expect((await q("select 1 from documents where id = any($1)", [ids])).rows).toHaveLength(0);
    const queued = (await q<{ reason: string }>("select reason from storage_deletions where storage_path = any($1)", [paths])).rows;
    expect(queued).toHaveLength(2);
    expect(queued.every((r) => r.reason === "erased")).toBe(true);
  });

  it("upload links that were never used are cleaned up after a day", async () => {
    const stale = await upload(manager, A.practiceId, { status: "pending", size: null });
    const fresh = await upload(manager, A.practiceId, { status: "pending", size: null });
    const ready = await upload(manager, A.practiceId);
    await svc(() => q("update documents set created_at = now() - interval '2 days' where id = any($1)", [[stale, ready]]));
    expect(await svc(async () => (await q<{ abandon_stale_uploads: number }>("select public.abandon_stale_uploads()")).rows[0].abandon_stale_uploads)).toBe(1);
    expect((await q("select 1 from documents where id = $1", [stale])).rows).toHaveLength(0);
    expect((await q("select 1 from documents where id = any($1)", [[fresh, ready]])).rows).toHaveLength(2);
    await expect(asUser(manager)(() => q("select public.abandon_stale_uploads()"))).rejects.toThrow();
  });
});

describe("the audit trail", () => {
  it("records who opened a file, without copying the file or its name", async () => {
    const id = await upload(dentist, A.practiceId, { category: "radiograph", title: "Upper left bitewing" });
    await asUser(dentist)(() => q("select public.log_document_access($1)", [id]));
    const rows = (await q<{ actor_user_id: string; metadata: Record<string, unknown> }>(
      "select actor_user_id, metadata from audit_logs where action = 'document.download' and entity_id = $1", [id])).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].actor_user_id).toBe(dentist);
    expect(rows[0].metadata).toMatchObject({ category: "radiograph", is_clinical: true });
    expect(JSON.stringify(rows[0].metadata)).not.toContain("bitewing");
  });

  it("refuses to log (and so to issue a link) for a document the person may not see", async () => {
    const clinical = await upload(dentist, A.practiceId, { category: "clinical_photo" });
    await expect(asUser(receptionist)(() => q("select public.log_document_access($1)", [clinical]))).rejects.toThrow();
    await expect(asUser(B.userId)(() => q("select public.log_document_access($1)", [clinical]))).rejects.toThrow();
    const deleted = await upload(receptionist, A.practiceId);
    await deleteDoc(receptionist, deleted);
    await expect(asUser(receptionist)(() => q("select public.log_document_access($1)", [deleted]))).rejects.toThrow();
  });

  it("uploads and changes are audited by field name only", async () => {
    const id = await upload(manager, A.practiceId, { title: "Private arrangement letter" });
    await asUser(manager)(() => q("update documents set title = 'Letter' where id = $1", [id]));
    const rows = (await q<{ action: string; metadata: unknown }>("select action, metadata from audit_logs where entity_type = 'document' and entity_id = $1 order by created_at", [id])).rows;
    expect(rows.map((r) => r.action)).toEqual(["document.create", "document.update"]);
    expect(JSON.stringify(rows)).not.toContain("Private arrangement");
  });
});

describe("patient B is untouched", () => {
  it("documents of one practice never leak into the other practice's patient", async () => {
    const id = await upload(B.userId, B.practiceId, { patient: patientB });
    expect(await visible(manager, id)).toBe(0);
    expect(await visible(B.userId, id)).toBe(1);
  });
});
