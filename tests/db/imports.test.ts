import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { randomUUID } from "node:crypto";
import { as, createMember, createPracticeWithOwner, createTestDb, type TestPractice } from "../helpers/pg";

/** Staged CSV imports against the real migrations: permissions, counting, and clearing personal data. */
let db: PGlite;
let A: TestPractice; let B: TestPractice;
let manager: string; let receptionist: string;

const asUser = (id: string) => <T,>(fn: () => Promise<T>) => as(db, { kind: "user", id }, fn);
const svc = <T,>(fn: () => Promise<T>) => as(db, { kind: "service" }, fn);
const q = <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params: unknown[] = []) => db.query<T>(sql, params);

const rows = (n: number) => Array.from({ length: n }, (_, i) => ({
  firstName: `Synth${i}`, lastName: "Patient", dateOfBirth: null, mobile: null, phone: null,
  email: `synth${i}@example.com`, externalId: null,
}));

const start = (practice: string, by: string, data: unknown[] = rows(3), file = "patients.csv") =>
  svc(async () => (await q<{ start_import_run: string }>(
    "select public.start_import_run($1,$2,'{\"email\":3}'::jsonb,$3::jsonb,$4) as start_import_run",
    [practice, file, JSON.stringify(data), by])).rows[0].start_import_run);

const claim = (run: string, limit = 50) =>
  svc(async () => (await q<{ id: string; row_number: number; payload: Record<string, unknown> }>(
    "select * from public.claim_import_rows($1,$2)", [run, limit])).rows);
const record = (rowId: string, status: string, error: string | null = null) =>
  svc(() => q("select public.record_import_row($1,$2,$3)", [rowId, status, error]));
const finish = (run: string, status = "completed", error: string | null = null) =>
  svc(async () => (await q<{ r: Record<string, number> }>("select public.finish_import_run($1,$2,$3) as r", [run, status, error])).rows[0].r);
const runRow = (run: string) =>
  q<{ status: string; total_rows: number; processed_rows: number; created_count: number; linked_count: number; review_count: number; failed_count: number; errors: { row: number; error: string }[] }>(
    "select status, total_rows, processed_rows, created_count, linked_count, review_count, failed_count, errors from import_runs where id = $1", [run]);

beforeAll(async () => {
  db = await createTestDb();
  A = await createPracticeWithOwner(db, "Elm Street Dental");
  B = await createPracticeWithOwner(db, "Riverside Dental Care");
  const ctx = { practiceId: A.practiceId, managerUserId: A.userId };
  manager = await createMember(db, ctx, "practice_manager");
  receptionist = await createMember(db, ctx, "receptionist");
});
afterAll(async () => { await db.close(); });

describe("who may import", () => {
  it("owners and managers see imports; other roles do not, and nobody sees another practice's", async () => {
    const run = await start(A.practiceId, manager);
    expect((await asUser(manager)(() => q("select id from import_runs where id = $1", [run]))).rows).toHaveLength(1);
    expect((await asUser(A.userId)(() => q("select id from import_runs where id = $1", [run]))).rows).toHaveLength(1);
    expect((await asUser(receptionist)(() => q("select id from import_runs where id = $1", [run]))).rows).toHaveLength(0);
    expect((await asUser(B.userId)(() => q("select id from import_runs"))).rows).toHaveLength(0);
  });

  it("the staged rows, which hold personal data, are invisible to every user", async () => {
    await start(A.practiceId, manager);
    await expect(asUser(manager)(() => q("select * from import_rows"))).rejects.toThrow(/permission denied/);
    await expect(asUser(A.userId)(() => q("select * from import_rows"))).rejects.toThrow(/permission denied/);
  });

  it("users cannot start, advance or finish a run themselves", async () => {
    const run = await start(A.practiceId, manager);
    await expect(asUser(manager)(() => q("select public.start_import_run($1,'x','{}'::jsonb,'[]'::jsonb,$2)", [A.practiceId, manager]))).rejects.toThrow();
    await expect(asUser(manager)(() => q("select * from public.claim_import_rows($1,10)", [run]))).rejects.toThrow();
    await expect(asUser(manager)(() => q("select public.finish_import_run($1,'completed',null)", [run]))).rejects.toThrow();
    const edit = await asUser(manager)(() => q("update import_runs set created_count = 99 where id = $1", [run])).catch(() => null);
    expect(edit === null || edit.affectedRows === 0).toBe(true);
    expect((await runRow(run)).rows[0].created_count).toBe(0);
  });
});

describe("staging and counting", () => {
  it("stages every row, queues one job, and hands rows out in file order", async () => {
    const run = await start(A.practiceId, manager, rows(5));
    expect((await runRow(run)).rows[0]).toMatchObject({ status: "pending", total_rows: 5, processed_rows: 0 });
    expect((await q("select 1 from jobs where type = 'import_patients' and payload ->> 'run_id' = $1", [run])).rows).toHaveLength(1);
    const batch = await claim(run, 2);
    expect(batch.map((r) => r.row_number)).toEqual([1, 2]);
    expect(batch[0].payload).toMatchObject({ firstName: "Synth0", email: "synth0@example.com" });
  });

  it("counts each outcome once, however often it is recorded, and keeps reasons by row number only", async () => {
    const run = await start(A.practiceId, manager, rows(4));
    const batch = await claim(run);
    await record(batch[0].id, "created");
    await record(batch[0].id, "failed", "should not count twice");
    await record(batch[1].id, "linked");
    await record(batch[2].id, "review");
    await record(batch[3].id, "failed", "the email address is not valid");
    const r = (await runRow(run)).rows[0];
    expect(r).toMatchObject({ status: "running", processed_rows: 4, created_count: 1, linked_count: 1, review_count: 1, failed_count: 1 });
    expect(r.errors).toEqual([{ row: 4, error: "the email address is not valid" }]);
    expect(JSON.stringify(r.errors)).not.toContain("synth3@example.com");
  });

  it("clears the staged personal data as each row is recorded, and all of it when the run ends", async () => {
    const run = await start(A.practiceId, manager, rows(3));
    const batch = await claim(run);
    await record(batch[0].id, "created");
    const left = await svc(() => q<{ payload: Record<string, unknown> }>("select payload from import_rows where id = $1", [batch[0].id]));
    expect(left.rows[0].payload).toEqual({});
    const summary = await finish(run);
    expect(summary).toMatchObject({ status: "completed", created: 1, processed: 1, total: 3 });
    expect((await svc(() => q("select 1 from import_rows where run_id = $1", [run]))).rows).toHaveLength(0);
    expect((await runRow(run)).rows[0].status).toBe("completed");
  });

  it("a claimed row is never handed out again once recorded", async () => {
    const run = await start(A.practiceId, manager, rows(2));
    const first = await claim(run);
    await record(first[0].id, "created");
    const second = await claim(run);
    expect(second.map((r) => r.row_number)).toEqual([2]);
  });

  it("refuses an empty file and one that is far too large", async () => {
    await expect(start(A.practiceId, manager, [])).rejects.toThrow(/nothing to import/);
    await expect(start(A.practiceId, manager, rows(20001))).rejects.toThrow(/too many rows/);
  });

  it("a failed run records why, and is still cleaned up", async () => {
    const run = await start(A.practiceId, manager, rows(2));
    const summary = await finish(run, "failed", "the file could not be read");
    expect(summary.status).toBe("failed");
    expect((await runRow(run)).rows[0].errors).toContainEqual({ row: 0, error: "the file could not be read" });
    expect((await svc(() => q("select 1 from import_rows where run_id = $1", [run]))).rows).toHaveLength(0);
    await expect(finish(randomUUID())).rejects.toThrow(/import not found/);
  });

  it("an import is audited without copying any of the imported values", async () => {
    const run = await start(A.practiceId, manager, rows(1), "march-list.csv");
    await finish(run);
    const audit = (await q<{ action: string; metadata: unknown }>(
      "select action, metadata from audit_logs where entity_type = 'import_run' and entity_id = $1 order by created_at", [run])).rows;
    expect(audit.length).toBeGreaterThanOrEqual(1);
    expect(audit[0].action).toBe("import_run.create");
    expect(JSON.stringify(audit)).not.toContain("synth0@example.com");
  });
});

describe("exports are recorded", () => {
  it("logs who exported and how many rows, and refuses someone without the permission", async () => {
    await asUser(manager)(() => q("select public.log_export($1,'patients_csv',42)", [A.practiceId]));
    const row = (await q<{ actor_user_id: string; metadata: Record<string, unknown> }>(
      "select actor_user_id, metadata from audit_logs where action = 'patients.export' order by created_at desc limit 1")).rows[0];
    expect(row.actor_user_id).toBe(manager);
    expect(row.metadata).toMatchObject({ kind: "patients_csv", rows: 42 });

    await expect(asUser(receptionist)(() => q("select public.log_export($1,'patients_csv',1)", [A.practiceId]))).rejects.toThrow();
    await expect(asUser(B.userId)(() => q("select public.log_export($1,'patients_csv',1)", [A.practiceId]))).rejects.toThrow();
    await expect(asUser(manager)(() => q("select public.log_export($1,'everything',1)", [A.practiceId]))).rejects.toThrow();
  });
});

describe("the permission matrix", () => {
  it("patients.import belongs to owners and managers only", async () => {
    const roles = (await q<{ role: string }>("select role from role_permissions where permission = 'patients.import' order by role")).rows.map((r) => r.role);
    expect(roles).toEqual(["organisation_owner", "practice_manager"]);
  });
});
