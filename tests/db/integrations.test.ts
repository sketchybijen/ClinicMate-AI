import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createMember, createPracticeWithOwner, createTestDb, type TestPractice } from "../helpers/pg";

/** Connections to other systems: who may change them, and what only the server may touch. */
let db: PGlite;
let A: TestPractice; let B: TestPractice;
let manager: string; let receptionist: string;

const asUser = (id: string) => <T,>(fn: () => Promise<T>) => as(db, { kind: "user", id }, fn);
const svc = <T,>(fn: () => Promise<T>) => as(db, { kind: "service" }, fn);
const q = <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params: unknown[] = []) => db.query<T>(sql, params);

const add = (user: string, practice: string, settings = '{"site":"main"}') =>
  asUser(user)(async () => (await q<{ id: string }>(
    "insert into integrations (practice_id, provider, settings) values ($1,'mock_pms',$2::jsonb) returning id", [practice, settings])).rows[0].id);
const row = (id: string) => q<{ status: string; credentials_encrypted: string | null; last_error: string | null; last_sync_at: string | null; settings: Record<string, unknown> }>(
  "select status, credentials_encrypted, last_error, last_sync_at, settings from integrations where id = $1", [id]);
const connect = (practice: string, secret: string | null = "encrypted-blob") =>
  svc(() => q("select public.set_integration_credentials($1,'mock_pms',$2)", [practice, secret]));

beforeAll(async () => {
  db = await createTestDb();
  A = await createPracticeWithOwner(db, "Elm Street Dental");
  B = await createPracticeWithOwner(db, "Riverside Dental Care");
  const ctx = { practiceId: A.practiceId, managerUserId: A.userId };
  manager = await createMember(db, ctx, "practice_manager");
  receptionist = await createMember(db, ctx, "receptionist");
});
afterAll(async () => { await db.close(); });

describe("who may connect another system", () => {
  it("managers add and change connections; other roles only look", async () => {
    const id = await add(manager, A.practiceId);
    expect((await asUser(receptionist)(() => q("select id from integrations where id = $1", [id]))).rows).toHaveLength(1);
    await expect(asUser(receptionist)(() => q("insert into integrations (practice_id, provider) values ($1,'mock_pms')", [A.practiceId]))).rejects.toThrow();
    const edit = await asUser(receptionist)(() => q("update integrations set sync_patients = false where id = $1", [id])).catch(() => null);
    expect(edit === null || edit.affectedRows === 0).toBe(true);
    const del = await asUser(receptionist)(() => q("delete from integrations where id = $1", [id])).catch(() => null);
    expect(del === null || del.affectedRows === 0).toBe(true);
    expect((await q("select 1 from integrations where id = $1", [id])).rows).toHaveLength(1);
  });

  it("another practice sees and touches nothing", async () => {
    const id = await add(manager, A.practiceId, '{"site":"second"}').catch(() => null);
    expect((await asUser(B.userId)(() => q("select 1 from integrations"))).rows).toHaveLength(0);
    await expect(asUser(B.userId)(() => q("insert into integrations (practice_id, provider) values ($1,'mock_pms')", [A.practiceId]))).rejects.toThrow();
    void id;
  });

  it("only one connection per system per practice, and unknown systems are refused", async () => {
    await expect(asUser(manager)(() => q("insert into integrations (practice_id, provider) values ($1,'mock_pms')", [A.practiceId]))).rejects.toThrow();
    await expect(asUser(manager)(() => q("insert into integrations (practice_id, provider) values ($1,'some_vendor')", [B.practiceId]))).rejects.toThrow();
  });
});

describe("what only the server owns", () => {
  it("a user cannot mark a connection working, write credentials or fake a sync time", async () => {
    const id = (await q<{ id: string }>("select id from integrations where practice_id = $1", [A.practiceId])).rows[0].id;
    // Those columns are not granted at all, so the attempt is refused rather than quietly ignored.
    for (const sql of [
      "update integrations set status = 'connected' where id = $1",
      "update integrations set credentials_encrypted = 'sneaky' where id = $1",
      "update integrations set last_sync_at = now() where id = $1",
      "update integrations set last_error = null where id = $1",
    ]) {
      await expect(asUser(manager)(() => q(sql, [id]))).rejects.toThrow(/permission denied/);
    }
    const r = (await row(id)).rows[0];
    expect(r.status).toBe("disconnected");
    expect(r.credentials_encrypted).toBeNull();
    expect(r.last_sync_at).toBeNull();
  });

  it("credentials are not even readable: the column is not granted", async () => {
    await connect(A.practiceId, "encrypted-blob");
    await expect(asUser(manager)(() => q("select credentials_encrypted from integrations"))).rejects.toThrow(/permission denied/);
    await expect(asUser(A.userId)(() => q("select credentials_encrypted from integrations"))).rejects.toThrow(/permission denied/);
    expect((await asUser(manager)(() => q("select status from integrations"))).rows[0].status).toBe("connected");
  });

  it("changing the settings disconnects it until the credentials are entered again", async () => {
    const id = (await q<{ id: string }>("select id from integrations where practice_id = $1", [A.practiceId])).rows[0].id;
    expect((await row(id)).rows[0].status).toBe("connected");
    await asUser(manager)(() => q(`update integrations set settings = '{"site":"other"}'::jsonb where id = $1`, [id]));
    const r = (await row(id)).rows[0];
    expect(r.status).toBe("disconnected");
    expect(r.credentials_encrypted).toBeNull();
    expect(r.settings).toEqual({ site: "other" });
  });

  it("changing only the sync switch keeps the connection", async () => {
    const id = (await q<{ id: string }>("select id from integrations where practice_id = $1", [A.practiceId])).rows[0].id;
    await connect(A.practiceId);
    await asUser(manager)(() => q("update integrations set sync_patients = false where id = $1", [id]));
    expect((await row(id)).rows[0].status).toBe("connected");
    await asUser(manager)(() => q("update integrations set sync_patients = true where id = $1", [id]));
  });

  it("the sync bookkeeping functions are service-role only", async () => {
    const id = (await q<{ id: string }>("select id from integrations where practice_id = $1", [A.practiceId])).rows[0].id;
    await expect(asUser(manager)(() => q("select public.set_integration_credentials($1,'mock_pms','x')", [A.practiceId]))).rejects.toThrow();
    await expect(asUser(manager)(() => q("select public.record_integration_sync($1,null,null)", [id]))).rejects.toThrow();
  });

  it("recording a sync stores the outcome; a failure is kept as an error with its reason", async () => {
    const id = (await q<{ id: string }>("select id from integrations where practice_id = $1", [A.practiceId])).rows[0].id;
    await svc(() => q("select public.record_integration_sync($1,null,'the system refused the key')", [id]));
    let r = (await row(id)).rows[0];
    expect(r.status).toBe("error");
    expect(r.last_error).toBe("the system refused the key");
    expect(r.last_sync_at).not.toBeNull();
    await svc(() => q("select public.record_integration_sync($1,null,null)", [id]));
    r = (await row(id)).rows[0];
    expect(r.status).toBe("connected");
    expect(r.last_error).toBeNull();
  });

  it("disconnecting removes the credentials, and an unknown practice is refused", async () => {
    const id = (await q<{ id: string }>("select id from integrations where practice_id = $1", [A.practiceId])).rows[0].id;
    await connect(A.practiceId, null);
    const r = (await row(id)).rows[0];
    expect(r.status).toBe("disconnected");
    expect(r.credentials_encrypted).toBeNull();
    await expect(connect(B.practiceId)).rejects.toThrow(/integration not found/);
  });
});

describe("synced records are staged like an import", () => {
  it("a sync run is a pms import run, and staged rows stay invisible", async () => {
    const run = await svc(async () => (await q<{ r: string }>(
      "select public.start_import_run($1,'mock_pms sync','{}'::jsonb,$2::jsonb,null,'pms_patients') as r",
      [A.practiceId, JSON.stringify([{ firstName: "Avery", lastName: "Sinclair", externalId: "MOCK-0001" }])])).rows[0].r);
    const r = (await q<{ kind: string; total_rows: number }>("select kind, total_rows from import_runs where id = $1", [run])).rows[0];
    expect(r).toMatchObject({ kind: "pms_patients", total_rows: 1 });
    expect((await q("select 1 from jobs where type = 'import_patients' and payload ->> 'run_id' = $1", [run])).rows).toHaveLength(1);
    await expect(asUser(manager)(() => q("select * from import_rows"))).rejects.toThrow(/permission denied/);
    await expect(svc(() => q("select public.start_import_run($1,'x','{}'::jsonb,'[{}]'::jsonb,null,'everything')", [A.practiceId]))).rejects.toThrow(/unknown import kind/);
  });
});

describe("the audit trail", () => {
  it("records connections and changes without copying any credential", async () => {
    const rows = (await q<{ action: string; metadata: unknown }>(
      "select action, metadata from audit_logs where entity_type = 'integration' order by created_at")).rows;
    expect(rows.length).toBeGreaterThanOrEqual(2);
    expect(rows[0].action).toBe("integration.create");
    expect(JSON.stringify(rows)).not.toContain("encrypted-blob");
    expect(JSON.stringify(rows)).not.toContain("sneaky");
  });
});
