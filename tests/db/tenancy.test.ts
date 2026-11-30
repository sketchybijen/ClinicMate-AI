import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createMember, createPracticeWithOwner, createTestDb, createUser, addMember, type TestPractice } from "../helpers/pg";
import { PERMISSIONS, ROLES, ROLE_PERMISSIONS, ROLE_LABELS } from "@/lib/auth/permissions";

/**
 * Organisation -> practice -> location tenancy and the role/permission model, tested against the
 * real migrations. Everything here runs as a signed-in database role under Row Level Security
 * unless a comment says otherwise.
 */
let db: PGlite;
let A: TestPractice;               // organisation A, practice A1 (primary location A1)
let B: TestPractice;               // organisation B, practice B1
let A2: { practiceId: string; locationId: string };   // a second practice in organisation A
let manager: string;               // practice manager of A1
let dentist: string;
let receptionist: string;
let adminStaff: string;
let locA1b: string;                // a second (non-primary) location of A1

const asUser = (id: string) => <T,>(fn: () => Promise<T>) => as(db, { kind: "user", id }, fn);
const svc = <T,>(fn: () => Promise<T>) => as(db, { kind: "service" }, fn);
const asOwnerA = asUserLater(() => A.userId);
function asUserLater(get: () => string) { return <T,>(fn: () => Promise<T>) => as(db, { kind: "user", id: get() }, fn); }
const q = <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params: unknown[] = []) => db.query<T>(sql, params);

beforeAll(async () => {
  db = await createTestDb();
  A = await createPracticeWithOwner(db, "Elm Street Dental");
  B = await createPracticeWithOwner(db, "Riverside Dental Care");

  // Organisation owner A adds a second practice and a second location to practice A1.
  A2 = await asOwnerA(async () => {
    const r = await q<{ r: { practice_id: string; location_id: string } }>(
      "select public.create_practice($1, 'Elm Street Orthodontics', '2 Mill Lane', null, 'Leeds', 'LS1 4AB') as r", [A.organisationId]);
    return { practiceId: r.rows[0].r.practice_id, locationId: r.rows[0].r.location_id };
  });
  // A second site: created by staff (name only), its address then goes live through publish; set directly here for the fixtures.
  locA1b = await asOwnerA(async () => (await q<{ id: string }>(
    "insert into locations (practice_id, name) values ($1, 'Elm Street North') returning id", [A.practiceId])).rows[0].id);
  await svc(() => q("update locations set address_line1 = '9 North Rd', city = 'Leeds', postcode = 'LS2 9AB' where id = $1", [locA1b]));

  const ctx = { practiceId: A.practiceId, managerUserId: A.userId };
  manager = await createMember(db, ctx, "practice_manager");
  dentist = await createMember(db, ctx, "dentist");
  receptionist = await createMember(db, ctx, "receptionist");
  adminStaff = await createMember(db, ctx, "admin_staff");

  // Some practice data to prove isolation against.
  await as(db, { kind: "service" }, async () => {
    for (const p of [A.practiceId, A2.practiceId, B.practiceId]) {
      await q("insert into services (practice_id, name, price_cents) values ($1, 'Check-up', 5000)", [p]);
      await q("insert into patients (practice_id, wa_id, name) values ($1, $2, 'Synthetic Patient')", [p, `447700${p.slice(0, 6).replace(/\D/g, "1")}`]);
    }
  });
});
afterAll(async () => { await db.close(); });

describe("permission matrix: database and TypeScript agree", () => {
  it("has exactly the roles in the TS list", async () => {
    const r = await q<{ key: string; label: string }>("select key, label from roles order by sort_order");
    expect(r.rows.map((x) => x.key)).toEqual([...ROLES]);
    for (const row of r.rows) expect(row.label).toBe(ROLE_LABELS[row.key as keyof typeof ROLE_LABELS]);
  });

  it("has exactly the permissions in the TS list", async () => {
    const r = await q<{ key: string }>("select key from permissions order by key");
    expect(r.rows.map((x) => x.key)).toEqual([...PERMISSIONS].sort());
  });

  it("grants every role exactly the permissions in the TS matrix", async () => {
    for (const role of ROLES) {
      const r = await q<{ permission: string }>("select permission from role_permissions where role = $1 order by permission", [role]);
      expect(r.rows.map((x) => x.permission), role).toEqual([...ROLE_PERMISSIONS[role]].sort());
    }
  });

  it("roles scoped to the organisation cannot be a practice role and vice versa", async () => {
    const r = await q<{ key: string; scope: string }>("select key, scope from roles order by sort_order");
    expect(r.rows.find((x) => x.key === "organisation_owner")?.scope).toBe("organisation");
    expect(r.rows.filter((x) => x.key !== "organisation_owner").every((x) => x.scope === "practice")).toBe(true);
  });

  it("reference data cannot be changed by signed-in users", async () => {
    await expect(asOwnerA(() => q("insert into role_permissions (role, permission) values ('dentist', 'members.manage')"))).rejects.toThrow(/permission denied/);
    await expect(asOwnerA(() => q("update roles set label = 'x'"))).rejects.toThrow(/permission denied/);
    await expect(asUser(manager)(() => q("delete from permissions"))).rejects.toThrow(/permission denied/);
  });
});

describe("organisation isolation", () => {
  it("a user sees only their own organisation, practices and locations", async () => {
    expect((await asOwnerA(() => q("select id from organisations"))).rows).toEqual([{ id: A.organisationId }]);
    const practices = (await asOwnerA(() => q<{ id: string }>("select id from practices"))).rows.map((r) => r.id).sort();
    expect(practices).toEqual([A.practiceId, A2.practiceId].sort());
    const locs = (await asOwnerA(() => q<{ practice_id: string }>("select practice_id from locations"))).rows;
    expect(locs.every((l) => l.practice_id !== B.practiceId)).toBe(true);
  });

  it("another organisation's owner cannot reach any of it", async () => {
    const asB = asUser(B.userId);
    for (const t of ["practices", "locations", "practice_members", "practice_settings", "services", "patients"]) {
      const col = t === "practices" ? "id" : "practice_id";
      const r = await asB(() => q(`select 1 from ${t} where ${col} = any($1::uuid[])`, [[A.practiceId, A2.practiceId]]));
      expect(r.rows, t).toHaveLength(0);
    }
    expect((await asB(() => q("select 1 from organisations where id = $1", [A.organisationId]))).rows).toHaveLength(0);
    expect((await asB(() => q("select 1 from users where id = any($1::uuid[])", [[A.userId, manager, receptionist]]))).rows).toHaveLength(0);
  });

  it("cannot create a practice or location inside another organisation", async () => {
    await expect(asUser(B.userId)(() => q("select public.create_practice($1, 'Sneaky', 'a', null, 'b', 'SW1A 1AA')", [A.organisationId]))).rejects.toThrow(/organisation owner/);
    await expect(asUser(B.userId)(() => q("insert into locations (practice_id, name) values ($1, 'Sneaky')", [A.practiceId]))).rejects.toThrow(/row-level security/);
  });

  it("cannot rename another organisation", async () => {
    const r = await asUser(B.userId)(() => q("update organisations set name = 'pwned' where id = $1", [A.organisationId]));
    expect(r.affectedRows).toBe(0);
  });

  it("only an organisation owner can rename the organisation", async () => {
    expect((await asUser(manager)(() => q("update organisations set name = 'x' where id = $1", [A.organisationId]))).affectedRows).toBe(0);
    expect((await asOwnerA(() => q("update organisations set name = 'Elm Street Dental Group' where id = $1", [A.organisationId]))).affectedRows).toBe(1);
  });
});

describe("practice isolation inside one organisation", () => {
  it("the organisation owner reaches every practice of the group", async () => {
    for (const p of [A.practiceId, A2.practiceId]) {
      expect((await asOwnerA(() => q("select 1 from services where practice_id = $1", [p]))).rows.length).toBeGreaterThan(0);
    }
  });

  it("a practice manager of A1 cannot see or change A2 (same organisation, different practice)", async () => {
    const asM = asUser(manager);
    expect((await asM(() => q("select 1 from practices where id = $1", [A2.practiceId]))).rows).toHaveLength(0);
    expect((await asM(() => q("select 1 from services where practice_id = $1", [A2.practiceId]))).rows).toHaveLength(0);
    expect((await asM(() => q("select 1 from patients where practice_id = $1", [A2.practiceId]))).rows).toHaveLength(0);
    await expect(asM(() => q("insert into services (practice_id, name) values ($1, 'x')", [A2.practiceId]))).rejects.toThrow(/row-level security/);
    await expect(asM(() => q("select public.add_practice_member($1, 'a@example.com', 'receptionist')", [A2.practiceId]))).rejects.toThrow(/permission/);
  });

  it("a user in several practices reaches each with their own role", async () => {
    // Make the dentist a receptionist at A2 as well (A2 is managed by the organisation owner).
    const email = (await q<{ email: string }>("select email from users where id = $1", [dentist])).rows[0].email;
    await addMember(db, { practiceId: A2.practiceId, managerUserId: A.userId }, email, "receptionist");
    const rows = (await asUser(dentist)(() => q<{ id: string }>("select id from practices order by name"))).rows.map((r) => r.id).sort();
    expect(rows).toEqual([A.practiceId, A2.practiceId].sort());
    // dentist at A1 cannot manage conversations; receptionist at A2 can (RLS follows the practice)
    const has = (p: string, perm: string) => asUser(dentist)(async () => (await q<{ ok: boolean }>("select public.has_practice_permission($1, $2) as ok", [p, perm])).rows[0].ok);
    expect(await has(A.practiceId, "conversations.manage")).toBe(false);
    expect(await has(A2.practiceId, "conversations.manage")).toBe(true);
    await q("delete from practice_members where practice_id = $1 and user_id = $2", [A2.practiceId, dentist]);
  });
});

describe("role permissions enforced by the database", () => {
  const perm = (user: string, practice: string, permission: string) =>
    asUser(user)(async () => (await q<{ ok: boolean }>("select public.has_practice_permission($1, $2) as ok", [practice, permission])).rows[0].ok);

  const people = () => ({ organisation_owner: A.userId, practice_manager: manager, dentist, receptionist, admin_staff: adminStaff });

  it("has_practice_permission matches the matrix for every role and permission", async () => {
    for (const [role, userId] of Object.entries(people())) {
      for (const p of PERMISSIONS) {
        const expected = (ROLE_PERMISSIONS[role as keyof typeof ROLE_PERMISSIONS] as readonly string[]).includes(p);
        expect(await perm(userId, A.practiceId, p), `${role} / ${p}`).toBe(expected);
      }
    }
  });

  it("a dentist reads conversations and patients but cannot reply, manage or edit knowledge", async () => {
    const asD = asUser(dentist);
    expect((await asD(() => q("select 1 from patients where practice_id = $1", [A.practiceId]))).rows.length).toBeGreaterThan(0);
    await expect(asD(() => q("insert into services (practice_id, name) values ($1, 'x')", [A.practiceId]))).rejects.toThrow(/row-level security/);
    expect((await asD(() => q("update appointment_requests set status = 'CONTACTED'"))).affectedRows).toBe(0);
  });

  it("administrative staff cannot pause conversations or change appointment requests", async () => {
    const { rows } = await q<{ id: string }>("select id from patients where practice_id = $1 limit 1", [A.practiceId]);
    const conv = (await as(db, { kind: "service" }, () => q<{ id: string }>("insert into conversations (practice_id, patient_id) values ($1, $2) returning id", [A.practiceId, rows[0].id]))).rows[0].id;
    expect((await asUser(adminStaff)(() => q("update conversations set ai_paused = true where id = $1", [conv]))).affectedRows).toBe(0);
    expect((await asUser(adminStaff)(() => q("select 1 from conversations where id = $1", [conv]))).rows).toHaveLength(1);
    expect((await asUser(receptionist)(() => q("update conversations set ai_paused = true where id = $1", [conv]))).affectedRows).toBe(1);
  });

  it("only practice.manage may change settings", async () => {
    for (const u of [dentist, receptionist, adminStaff]) {
      expect((await asUser(u)(() => q("update practice_settings set ai_enabled = false where practice_id = $1", [A.practiceId]))).affectedRows).toBe(0);
    }
    expect((await asUser(manager)(() => q("update practice_settings set ai_enabled = true where practice_id = $1", [A.practiceId]))).affectedRows).toBe(1);
  });

  it("knowledge: managers and owners edit drafts and publish; everyone else is refused", async () => {
    for (const u of [dentist, receptionist, adminStaff]) {
      await expect(asUser(u)(() => q("select public.publish_knowledge($1)", [A.practiceId]))).rejects.toThrow(/permission to publish/);
      await expect(asUser(u)(() => q("select public.discard_knowledge_drafts($1)", [A.practiceId]))).rejects.toThrow(/permission to discard/);
    }
    await asUser(manager)(() => q("insert into services (practice_id, name, price_cents) values ($1, 'Whitening consultation', 0)", [A.practiceId]));
    const r = await asUser(manager)(() => q<{ r: { services: number } }>("select public.publish_knowledge($1) as r", [A.practiceId]));
    expect(r.rows[0].r.services).toBeGreaterThanOrEqual(1);
    // another practice's manager cannot publish here
    await expect(asUser(B.userId)(() => q("select public.publish_knowledge($1)", [A.practiceId]))).rejects.toThrow(/permission to publish/);
  });

  it("publishing applies a pending practice name and each LOCATION's own draft, and only those", async () => {
    await asUser(manager)(() => q(`update practice_settings set draft = '{"name":"Elm Street Dental Studio"}'::jsonb where practice_id = $1`, [A.practiceId]));
    await asUser(manager)(() => q(
      `update locations set draft = '{"phone":"+441132000000","address_line1":"1 New Road","opening_hours":{"mon":{"open":"08:00","close":"18:00"}}}'::jsonb where practice_id = $1 and is_primary`,
      [A.practiceId]));
    await asUser(manager)(() => q("select public.publish_knowledge($1)", [A.practiceId]));
    const p = (await q<{ name: string }>("select name from practices where id = $1", [A.practiceId])).rows[0];
    expect(p.name).toBe("Elm Street Dental Studio");
    const primary = (await q<{ phone: string; address_line1: string; opening_hours: unknown }>("select phone, address_line1, opening_hours from locations where practice_id = $1 and is_primary", [A.practiceId])).rows[0];
    expect(primary).toMatchObject({ phone: "+441132000000", address_line1: "1 New Road", opening_hours: { mon: { open: "08:00", close: "18:00" } } });
    const other = (await q<{ phone: string | null; address_line1: string }>("select phone, address_line1 from locations where id = $1", [locA1b])).rows[0];
    expect(other).toEqual({ phone: null, address_line1: "9 North Rd" });
  });
});

describe("team management", () => {
  const ctx = () => ({ practiceId: A.practiceId, managerUserId: manager });

  it("only members.manage can add members (receptionist, dentist and admin staff cannot)", async () => {
    const email = (await q<{ email: string }>("select email from users where id = $1", [await createUser(db, "newhire@example.com")])).rows[0].email;
    for (const u of [dentist, receptionist, adminStaff]) {
      await expect(addMember(db, { practiceId: A.practiceId, managerUserId: u }, email, "receptionist")).rejects.toThrow(/permission to manage/);
    }
    await expect(addMember(db, ctx(), email, "receptionist")).resolves.toBeTruthy();
  });

  it("rejects unknown accounts, invalid roles and duplicates", async () => {
    await expect(addMember(db, ctx(), "nobody@example.com", "receptionist")).rejects.toThrow(/no account found/);
    const email = (await q<{ email: string }>("select email from users where id = $1", [receptionist])).rows[0].email;
    await expect(addMember(db, ctx(), email, "receptionist")).rejects.toThrow(/unique|duplicate/i);
    const other = await createUser(db, "roles@example.com");
    void other;
    await expect(addMember(db, ctx(), "roles@example.com", "organisation_owner")).rejects.toThrow(/invalid role/);
    await expect(addMember(db, ctx(), "roles@example.com", "owner")).rejects.toThrow(/invalid role/);
  });

  it("cannot add an organisation owner as a practice member", async () => {
    const email = (await q<{ email: string }>("select email from users where id = $1", [A.userId])).rows[0].email;
    await expect(addMember(db, ctx(), email, "receptionist")).rejects.toThrow(/already owns/);
  });

  it("a manager cannot change their own membership (no self-escalation, no self-lockout)", async () => {
    expect((await asUser(manager)(() => q("update practice_members set role = 'receptionist' where user_id = $1", [manager]))).affectedRows).toBe(0);
    expect((await asUser(manager)(() => q("update practice_members set status = 'suspended' where user_id = $1", [manager]))).affectedRows).toBe(0);
    expect((await asUser(manager)(() => q("delete from practice_members where user_id = $1", [manager]))).affectedRows).toBe(0);
  });

  it("a manager can change another member's role and restrict locations, but only to practice roles", async () => {
    expect((await asUser(manager)(() => q("update practice_members set role = 'admin_staff' where user_id = $1", [adminStaff]))).affectedRows).toBe(1);
    await expect(asUser(manager)(() => q("update practice_members set role = 'organisation_owner' where user_id = $1", [adminStaff]))).rejects.toThrow(/check|violates/i);
    await expect(asUser(manager)(() => q("update practice_members set role = 'janitor' where user_id = $1", [adminStaff]))).rejects.toThrow(/check|violates|foreign key/i);
    // a user_id or practice_id can never be rewritten (column not granted)
    await expect(asUser(manager)(() => q("update practice_members set practice_id = $1 where user_id = $2", [B.practiceId, adminStaff]))).rejects.toThrow(/permission denied/);
    await expect(asUser(manager)(() => q("update practice_members set user_id = $1 where user_id = $2", [B.userId, adminStaff]))).rejects.toThrow(/permission denied/);
  });

  it("a practice manager must have access to all locations", async () => {
    await expect(asUser(manager)(() => q("update practice_members set all_locations = false where user_id = $1", [adminStaff]))).resolves.toBeTruthy();
    await expect(asUser(manager)(() => q("select public.add_practice_member($1, 'x@example.com', 'practice_manager', $2::uuid[])", [A.practiceId, [locA1b]]))).rejects.toThrow(/every location|no account/);
    // flip back for later tests
    await asUser(manager)(() => q("update practice_members set all_locations = true where user_id = $1", [adminStaff]));
    await expect(q("update practice_members set all_locations = false where role = 'practice_manager'")).rejects.toThrow(/practice_members_manager_all_locations/);
  });

  it("a suspended member loses all access immediately", async () => {
    const temp = await createMember(db, ctx(), "receptionist");
    expect((await asUser(temp)(() => q("select 1 from services where practice_id = $1", [A.practiceId]))).rows.length).toBeGreaterThan(0);
    expect((await asUser(manager)(() => q("update practice_members set status = 'suspended' where user_id = $1", [temp]))).affectedRows).toBe(1);
    expect((await asUser(temp)(() => q("select 1 from services where practice_id = $1", [A.practiceId]))).rows).toHaveLength(0);
    expect((await asUser(temp)(() => q("select 1 from practices"))).rows).toHaveLength(0);
    // and a removed member likewise
    expect((await asUser(manager)(() => q("delete from practice_members where user_id = $1", [temp]))).affectedRows).toBe(1);
  });
});

describe("locations and location-level access", () => {
  const canAccess = (user: string, location: string) =>
    asUser(user)(async () => (await q<{ ok: boolean }>("select public.can_access_location($1) as ok", [location])).rows[0].ok);

  it("every practice has exactly one primary location", async () => {
    const r = await q<{ practice_id: string; n: string }>("select practice_id, count(*) filter (where is_primary) as n from locations group by practice_id");
    expect(r.rows.every((x) => Number(x.n) === 1)).toBe(true);
    await expect(q("insert into locations (practice_id, name, is_primary) values ($1, 'Second primary', true)", [A.practiceId])).rejects.toThrow(/locations_one_primary_per_practice/);
  });

  it("location names are unique within a practice (case-insensitive) but may repeat across practices", async () => {
    await expect(q("insert into locations (practice_id, name) values ($1, 'ELM STREET NORTH')", [A.practiceId])).rejects.toThrow(/locations_name_per_practice/);
    await expect(q("insert into locations (practice_id, name) values ($1, 'Elm Street North')", [B.practiceId])).resolves.toBeTruthy();
  });

  it("managers add locations (name and draft only); others cannot; location details change only through publish", async () => {
    const asM = asUser(manager);
    expect((await asM(() => q("insert into locations (practice_id, name) values ($1, 'Pop-up') returning id", [A.practiceId]))).rows).toHaveLength(1);
    for (const u of [dentist, receptionist, adminStaff]) {
      await expect(asUser(u)(() => q("insert into locations (practice_id, name) values ($1, 'Nope')", [A.practiceId]))).rejects.toThrow(/row-level security/);
    }
    await expect(asM(() => q("insert into locations (practice_id, name, is_primary) values ($1, 'x', true)", [A.practiceId]))).rejects.toThrow(/permission denied/);
    await expect(asM(() => q("insert into locations (practice_id, name, phone) values ($1, 'Live phone', '+441132999999')", [A.practiceId]))).rejects.toThrow(/permission denied/);
    // live content columns are not writable by anyone signed in, primary or not
    await expect(asM(() => q("update locations set phone = '+441132999999' where practice_id = $1 and is_primary", [A.practiceId]))).rejects.toThrow(/permission denied/);
    await expect(asM(() => q("update locations set phone = '+441132999999' where id = $1", [locA1b]))).rejects.toThrow(/permission denied/);
    // the draft and the name are editable for every location (the primary included)
    expect((await asM(() => q(`update locations set draft = '{"phone":"+441132999999"}'::jsonb where id = $1`, [locA1b]))).affectedRows).toBe(1);
    expect((await asM(() => q("update locations set name = 'Elm Street North Clinic' where id = $1", [locA1b]))).affectedRows).toBe(1);
    expect((await asM(() => q("delete from locations where practice_id = $1 and is_primary", [A.practiceId]))).affectedRows).toBe(0);
    await expect(asM(() => q("update locations set practice_id = $1 where id = $2", [A2.practiceId, locA1b]))).rejects.toThrow(/permission denied/);
    // format checks apply when the draft goes live, and abort the whole publish
    await asM(() => q(`update locations set draft = '{"phone":"07912 345678"}'::jsonb where id = $1`, [locA1b]));
    await expect(asM(() => q("select public.publish_knowledge($1)", [A.practiceId]))).rejects.toThrow(/locations_phone_uk_e164/);
    await asM(() => q("update locations set draft = null where id = $1", [locA1b]));
  });

  it("all-locations members and organisation owners reach every location", async () => {
    for (const user of [A.userId, manager, receptionist, dentist]) {
      expect(await canAccess(user, locA1b)).toBe(true);
      expect(await canAccess(user, A.locationId)).toBe(true);
    }
    expect(await canAccess(B.userId, locA1b)).toBe(false);
    expect(await canAccess(manager, A2.locationId)).toBe(false);   // another practice
  });

  it("a restricted member reaches only the listed locations", async () => {
    const restricted = await createMember(db, { practiceId: A.practiceId, managerUserId: manager }, "receptionist", [locA1b]);
    expect(await canAccess(restricted, locA1b)).toBe(true);
    expect(await canAccess(restricted, A.locationId)).toBe(false);
    // still sees the practice itself (practice-wide data), but location data is filtered by can_access_location
    expect((await asUser(restricted)(() => q("select 1 from practices where id = $1", [A.practiceId]))).rows).toHaveLength(1);
  });

  it("location restrictions cannot point at another practice's location", async () => {
    await expect(createMember(db, { practiceId: A.practiceId, managerUserId: manager }, "receptionist", [B.locationId])).rejects.toThrow(/foreign key|violates/i);
    await expect(createMember(db, { practiceId: A.practiceId, managerUserId: manager }, "receptionist", [A2.locationId])).rejects.toThrow(/foreign key|violates/i);
  });

  it("a restricted member cannot widen their own access", async () => {
    const restricted = await createMember(db, { practiceId: A.practiceId, managerUserId: manager }, "dentist", [locA1b]);
    const memberId = (await q<{ id: string }>("select id from practice_members where user_id = $1", [restricted])).rows[0].id;
    expect((await asUser(restricted)(() => q("update practice_members set all_locations = true where id = $1", [memberId]))).affectedRows).toBe(0);
    await expect(asUser(restricted)(() => q("insert into practice_member_locations (practice_id, member_id, location_id) values ($1, $2, $3)", [A.practiceId, memberId, A.locationId]))).rejects.toThrow(/row-level security/);
    // a manager also cannot edit their OWN location rows
    const mgrId = (await q<{ id: string }>("select id from practice_members where user_id = $1", [manager])).rows[0].id;
    await expect(asUser(manager)(() => q("insert into practice_member_locations (practice_id, member_id, location_id) values ($1, $2, $3)", [A.practiceId, mgrId, locA1b]))).rejects.toThrow(/row-level security|foreign key/);
  });
});

describe("tenant-scoped foreign keys", () => {
  it("a conversation cannot reference another practice's patient", async () => {
    const patientB = (await q<{ id: string }>("select id from patients where practice_id = $1 limit 1", [B.practiceId])).rows[0].id;
    await expect(as(db, { kind: "service" }, () => q("insert into conversations (practice_id, patient_id) values ($1, $2)", [A.practiceId, patientB]))).rejects.toThrow(/conversations_patient_same_practice/);
  });

  it("a message cannot reference another practice's conversation", async () => {
    const patientB = (await q<{ id: string }>("select id from patients where practice_id = $1 limit 1", [B.practiceId])).rows[0].id;
    const convB = (await as(db, { kind: "service" }, () => q<{ id: string }>("insert into conversations (practice_id, patient_id) values ($1, $2) returning id", [B.practiceId, patientB]))).rows[0].id;
    await expect(as(db, { kind: "service" }, () => q("insert into messages (practice_id, conversation_id, direction, sender_type, body) values ($1, $2, 'inbound', 'customer', 'x')", [A.practiceId, convB]))).rejects.toThrow(/messages_conversation_same_practice/);
  });

  it("an appointment request cannot reference another practice's patient, and a handoff cannot reference another practice's conversation", async () => {
    const patientB = (await q<{ id: string }>("select id from patients where practice_id = $1 limit 1", [B.practiceId])).rows[0].id;
    await expect(as(db, { kind: "service" }, () => q(
      "insert into appointment_requests (practice_id, patient_id, customer_name, whatsapp_number, service_name, preferred_date, preferred_time) values ($1,$2,'x','1','x','2027-01-01','x')",
      [A.practiceId, patientB]))).rejects.toThrow(/appointment_requests_patient_same_practice/);
    const convB = (await q<{ id: string }>("select id from conversations where practice_id = $1 limit 1", [B.practiceId])).rows[0].id;
    await expect(as(db, { kind: "service" }, () => q("insert into handoffs (practice_id, conversation_id, reason) values ($1, $2, 'other')", [A.practiceId, convB]))).rejects.toThrow(/handoffs_conversation_same_practice/);
  });
});

describe("handover reasons", () => {
  it("accepts the dental reasons and rejects the retired salon one", async () => {
    const patient = (await q<{ id: string }>("select id from patients where practice_id = $1 limit 1", [A.practiceId])).rows[0].id;
    for (const reason of ["clinical_concern", "urgent_clinical"]) {
      const conv = (await as(db, { kind: "service" }, () => q<{ id: string }>("insert into conversations (practice_id, patient_id) values ($1, $2) on conflict (practice_id, patient_id, channel) do update set updated_at = now() returning id", [A.practiceId, patient]))).rows[0].id;
      await as(db, { kind: "service" }, () => q("delete from handoffs where conversation_id = $1", [conv]));
      await expect(as(db, { kind: "service" }, () => q("insert into handoffs (practice_id, conversation_id, reason) values ($1, $2, $3)", [A.practiceId, conv, reason]))).resolves.toBeTruthy();
    }
    const conv = (await q<{ id: string }>("select id from conversations where practice_id = $1 limit 1", [A.practiceId])).rows[0].id;
    await as(db, { kind: "service" }, () => q("delete from handoffs where conversation_id = $1", [conv]));
    await expect(as(db, { kind: "service" }, () => q("insert into handoffs (practice_id, conversation_id, reason) values ($1, $2, 'allergy_or_reaction')", [A.practiceId, conv]))).rejects.toThrow(/handoffs_reason_check/);
  });
});

describe("functions are not callable by the wrong role", () => {
  it("anonymous users cannot call onboarding, team or tenancy functions", async () => {
    const anon = <T,>(fn: () => Promise<T>) => as(db, { kind: "anon" }, fn);
    await expect(anon(() => q("select public.create_organisation_with_practice('x','x')"))).rejects.toThrow(/permission denied/);
    await expect(anon(() => q("select public.create_practice($1, 'x')", [A.organisationId]))).rejects.toThrow(/permission denied/);
    await expect(anon(() => q("select public.add_practice_member($1, 'a@b.co', 'dentist')", [A.practiceId]))).rejects.toThrow(/permission denied/);
    await expect(anon(() => q("select public.has_practice_permission($1, 'knowledge.view')", [A.practiceId]))).rejects.toThrow(/permission denied/);
    await expect(anon(() => q("select public.can_access_location($1)", [A.locationId]))).rejects.toThrow(/permission denied/);
  });

  it("signed-in users cannot call the server-only messaging functions", async () => {
    await expect(asOwnerA(() => q("select public.apply_ai_decision($1, $1, $1, 'x', null, null, null, null, null)", [A.practiceId]))).rejects.toThrow(/permission denied/);
    await expect(asOwnerA(() => q("select public.ingest_inbound_message($1, 'e', '1', null, 'w', 'text', 'x', now(), '{}')", [A.practiceId]))).rejects.toThrow(/permission denied/);
    await expect(asOwnerA(() => q("select public.queue_outbound_message($1, $1, 'x', 'staff')", [A.practiceId]))).rejects.toThrow(/permission denied/);
  });
});
