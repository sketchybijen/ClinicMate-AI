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

export async function createTestDb(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(SUPABASE_STUB);
  const files = fs.readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) {
    await db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8"));
  }
  // Mirror Supabase's post-migration state: service_role has full access.
  await db.exec(`grant all on all tables in schema public to service_role;
                 grant all on all sequences in schema public to service_role;
                 grant execute on all functions in schema public to service_role;`);
  return db;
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

/** Create a salon owned by a fresh user through the real onboarding RPC. */
export async function createSalonWithOwner(db: PGlite, name: string) {
  const userId = await createUser(db, `${name.toLowerCase().replace(/\W+/g, "")}-${randomUUID().slice(0, 6)}@example.com`);
  const salonId = await as(db, { kind: "user", id: userId }, async () => {
    const r = await db.query<{ create_salon_with_owner: string }>(
      "select public.create_salon_with_owner($1, 'nails', '1 High St', null, 'London', 'SW1A 1AA', null, '{}'::jsonb, 'Owner') as create_salon_with_owner",
      [name],
    );
    return r.rows[0].create_salon_with_owner;
  });
  return { userId, salonId };
}
