/**
 * In-process Postgres (PGlite) harness that applies the real Supabase migrations.
 *
 * Supabase-specific pieces are stubbed: the anon/authenticated/service_role roles,
 * the auth schema, auth.users and auth.uid(). Everything else is the production SQL,
 * so RLS and grant behaviour tested here is the behaviour Supabase will enforce.
 *
 * What this does NOT verify: Supabase's real GoTrue JWT handling and PostgREST.
 */
import { PGlite } from "@electric-sql/pglite";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

const MIGRATIONS_DIR = path.resolve(__dirname, "../../supabase/migrations");

const SUPABASE_STUB = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  create schema auth;
  create table auth.users (
    id uuid primary key default gen_random_uuid(),
    email text,
    raw_user_meta_data jsonb default '{}'::jsonb
  );
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $$;
  grant usage on schema public to anon, authenticated, service_role;
  grant usage on schema auth to anon, authenticated, service_role;
  grant execute on function auth.uid() to anon, authenticated, service_role;
  -- Mimic Supabase's default privileges: new public objects are open to API roles,
  -- which is why the migrations explicitly revoke and re-grant.
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
`;

/** Migration files in order. */
const migrationFiles = () => fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();

/** Mirror Supabase's post-migration state: service_role has full access. */
const SERVICE_GRANTS = `grant all on all tables in schema public to service_role;
                 grant all on all sequences in schema public to service_role;
                 grant execute on all functions in schema public to service_role;`;

/**
 * Create a database with the Supabase stubs and the real migrations applied. Pass `through` (a
 * migration file name prefix such as "20261127000009") to stop early, e.g. to test a data migration
 * against the previous schema; then call applyMigrationsAfter() to continue.
 */
export async function createTestDb(through?: string): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(SUPABASE_STUB);
  for (const file of migrationFiles()) {
    if (through && file.slice(0, through.length) > through) break;
    await db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8"));
  }
  await db.exec(SERVICE_GRANTS);
  return db;
}

/** Apply every migration strictly after the one starting with `after`. */
export async function applyMigrationsAfter(db: PGlite, after: string) {
  for (const file of migrationFiles()) {
    if (file.slice(0, after.length) <= after) continue;
    await db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8"));
  }
  await db.exec(SERVICE_GRANTS);
}

export type Actor = { kind: "anon" } | { kind: "service" } | { kind: "user"; id: string };

/** Run `fn` as a given database actor, then restore the superuser session. */
export async function as<T>(db: PGlite, actor: Actor, fn: () => Promise<T>): Promise<T> {
  const role = actor.kind === "anon" ? "anon" : actor.kind === "service" ? "service_role" : "authenticated";
  await db.exec(`select set_config('request.jwt.claim.sub', '${actor.kind === "user" ? actor.id : ""}', false)`);
  await db.exec(`set role ${role}`);
  try {
    return await fn();
  } finally {
    await db.exec("reset role");
    await db.exec(`select set_config('request.jwt.claim.sub', '', false)`);
  }
}

export async function createUser(db: PGlite, email: string): Promise<string> {
  const id = randomUUID();
  await db.query("insert into auth.users (id, email) values ($1, $2)", [id, email]);
  return id;
}

export interface TestPractice { userId: string; organisationId: string; practiceId: string; locationId: string }

/**
 * Create an organisation with one practice and its primary location, owned by a fresh user, through
 * the real onboarding RPC. The owner is an organisation owner (access to every practice in the group).
 */
export async function createPracticeWithOwner(db: PGlite, name: string): Promise<TestPractice> {
  const userId = await createUser(db, `${name.toLowerCase().replace(/W+/g, "")}-${randomUUID().slice(0, 6)}@example.com`);
  const created = await as(db, { kind: "user", id: userId }, async () => {
    const r = await db.query<{ r: { organisation_id: string; practice_id: string; location_id: string } }>(
      "select public.create_organisation_with_practice($1, $1, '1 High St', null, 'London', 'SW1A 1AA', null, '{}'::jsonb, 'Owner') as r",
      [name],
    );
    return r.rows[0].r;
  });
  return { userId, organisationId: created.organisation_id, practiceId: created.practice_id, locationId: created.location_id };
}

/** Add an existing user to a practice with a role (through the real RPC, as a user who may manage the team). */
export async function addMember(db: PGlite, p: { practiceId: string; managerUserId: string }, email: string, role: string, locationIds: string[] | null = null) {
  return as(db, { kind: "user", id: p.managerUserId }, async () => {
    const r = await db.query<{ id: string }>("select public.add_practice_member($1, $2, $3, $4) as id", [p.practiceId, email, role, locationIds]);
    return r.rows[0].id;
  });
}

/** Create a user and attach them to a practice with a role. Returns the new user's id. */
export async function createMember(db: PGlite, p: { practiceId: string; managerUserId: string }, role: string, locationIds: string[] | null = null) {
  const email = `${role}-${randomUUID().slice(0, 6)}@example.com`;
  const userId = await createUser(db, email);
  await addMember(db, p, email, role, locationIds);
  return userId;
}
