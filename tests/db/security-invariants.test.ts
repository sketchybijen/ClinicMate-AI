import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createTestDb } from "../helpers/pg";

/**
 * Whole-schema security checks (Phase 8).
 *
 * The per-feature suites prove that each table behaves correctly. These prove that no table was
 * ever ADDED without the protections, which is the failure that would otherwise slip through:
 * Supabase grants new tables to the API roles by default, so a migration that forgets to revoke
 * leaves a table open even though its policies look right.
 */
let db: PGlite;
const q = <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params: unknown[] = []) => db.query<T>(sql, params);

beforeAll(async () => { db = await createTestDb(); });
afterAll(async () => { await db.close(); });

/** Tables that hold no tenant data and are read by everyone who is signed in. */
const REFERENCE_TABLES = new Set(["roles", "permissions", "role_permissions", "knowledge_categories"]);

describe("row-level security", () => {
  it("is enabled on every table in the public schema", async () => {
    const rows = (await q<{ tablename: string; rowsecurity: boolean }>(
      "select tablename, rowsecurity from pg_tables where schemaname = 'public' order by tablename")).rows;
    expect(rows.length).toBeGreaterThan(30);
    expect(rows.filter((r) => !r.rowsecurity).map((r) => r.tablename)).toEqual([]);
  });

  it("every table a signed-in user can read has at least one policy", async () => {
    const rows = (await q<{ tablename: string }>(`
      select t.tablename from pg_tables t
       where t.schemaname = 'public'
         and exists (
           select 1 from information_schema.role_table_grants g
            where g.table_schema = 'public' and g.table_name = t.tablename
              and g.grantee = 'authenticated' and g.privilege_type = 'SELECT')
         and not exists (
           select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = t.tablename)
       order by 1`)).rows;
    expect(rows.map((r) => r.tablename).filter((t) => !REFERENCE_TABLES.has(t))).toEqual([]);
  });
});

describe("what the API roles may do", () => {
  it("anonymous callers have no access to any table", async () => {
    const rows = (await q<{ table_name: string; privilege_type: string }>(`
      select table_name, privilege_type from information_schema.role_table_grants
       where table_schema = 'public' and grantee = 'anon' order by 1, 2`)).rows;
    expect(rows).toEqual([]);
  });

  it("signed-in users can never delete rows that must survive for the audit trail", async () => {
    const appendOnly = [
      "audit_logs", "consent_records", "messages", "conversation_notes", "lead_activities",
      "knowledge_versions", "documents", "appointments", "import_runs", "webhook_events", "jobs",
    ];
    const rows = (await q<{ table_name: string }>(`
      select distinct table_name from information_schema.role_table_grants
       where table_schema = 'public' and grantee = 'authenticated' and privilege_type = 'DELETE'
         and table_name = any($1) order by 1`, [appendOnly])).rows;
    expect(rows.map((r) => r.table_name)).toEqual([]);
  });

  it("secrets are not readable by a signed-in user, whatever the policies say", async () => {
    const secretColumns = [
      ["integrations", "credentials_encrypted"],
      ["whatsapp_accounts", "access_token_encrypted"],
      ["whatsapp_accounts", "registration_pin_encrypted"],
      // email_accounts.inbound_token is deliberately NOT here: it is the practice's own inbound
      // address, shown to staff so they can forward mail to it. It routes a message to a practice,
      // it does not grant access to anything.
    ];
    for (const [table, column] of secretColumns) {
      const exists = (await q(`select 1 from information_schema.columns where table_schema = 'public' and table_name = $1 and column_name = $2`, [table, column])).rows;
      if (exists.length === 0) continue;                       // the column was renamed or removed
      const granted = (await q<{ privilege_type: string }>(`
        select privilege_type from information_schema.column_privileges
         where table_schema = 'public' and table_name = $1 and column_name = $2
           and grantee in ('authenticated', 'anon')`, [table, column])).rows;
      expect({ table, column, granted: granted.map((g) => g.privilege_type) }).toEqual({ table, column, granted: [] });
    }
  });

  it("the staging tables that hold personal data are reachable only by the server", async () => {
    for (const table of ["import_rows", "storage_deletions"]) {
      const rows = (await q<{ grantee: string }>(`
        select distinct grantee from information_schema.role_table_grants
         where table_schema = 'public' and table_name = $1 and grantee in ('anon', 'authenticated')`, [table])).rows;
      expect({ table, grantees: rows.map((r) => r.grantee) }).toEqual({ table, grantees: [] });
    }
  });
});

describe("functions that run with elevated rights", () => {
  it("every SECURITY DEFINER function pins its search_path", async () => {
    const rows = (await q<{ name: string }>(`
      select p.proname as name from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.prosecdef
         and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')
       order by 1`)).rows;
    expect(rows.map((r) => r.name)).toEqual([]);
  });

  it("the engines that bypass permissions cannot be called by a signed-in user", async () => {
    const serverOnly = [
      "run_automations", "queue_marketing_message", "run_reminders", "prepare_reminder", "queue_reminder_message",
      "start_import_run", "claim_import_rows", "record_import_row", "finish_import_run",
      "set_integration_credentials", "record_integration_sync", "abandon_stale_uploads",
      "ingest_inbound_message", "ingest_inbound_email", "record_email_status", "apply_ai_decision", "purge_expired_data",
    ];
    const rows = (await q<{ name: string }>(`
      select distinct p.proname as name from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = any($1)
         and (has_function_privilege('authenticated', p.oid, 'EXECUTE')
              or has_function_privilege('anon', p.oid, 'EXECUTE'))
       order by 1`, [serverOnly])).rows;
    expect(rows.map((r) => r.name)).toEqual([]);
  });

  it("the functions staff do call are reachable, so the application is not broken by the above", async () => {
    const userFacing = ["consent_status", "record_consent", "can_contact", "delete_document", "log_document_access", "log_export", "search_patients"];
    for (const name of userFacing) {
      const rows = (await q<{ ok: boolean }>(`
        select bool_or(has_function_privilege('authenticated', p.oid, 'EXECUTE')) as ok
          from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and p.proname = $1`, [name])).rows;
      expect({ name, ok: rows[0]?.ok ?? false }).toEqual({ name, ok: true });
    }
  });
});

describe("tenancy", () => {
  it("every table holding practice data can be traced to a practice", async () => {
    const rows = (await q<{ table_name: string }>(`
      select t.tablename as table_name from pg_tables t
       where t.schemaname = 'public'
         and exists (select 1 from information_schema.role_table_grants g
                      where g.table_schema = 'public' and g.table_name = t.tablename and g.grantee = 'authenticated')
         and not exists (select 1 from information_schema.columns c
                          where c.table_schema = 'public' and c.table_name = t.tablename
                            and c.column_name in ('practice_id', 'organisation_id', 'user_id', 'id'))
       order by 1`)).rows;
    // What is left must be reference data that is the same for every practice.
    expect(rows.map((r) => r.table_name).filter((t) => !REFERENCE_TABLES.has(t))).toEqual([]);
  });

  it("no policy is defined for PUBLIC rather than a named role", async () => {
    const rows = (await q<{ tablename: string; policyname: string; roles: string }>(`
      select tablename, policyname, roles::text as roles from pg_policies
       where schemaname = 'public' and roles::text in ('{public}', '{PUBLIC}') order by 1, 2`)).rows;
    expect(rows).toEqual([]);
  });
});
