import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createMember, createPracticeWithOwner, createTestDb, type TestPractice } from "../helpers/pg";

/**
 * practitioner_locations against the real migrations: who may link a practitioner to a location,
 * that links cannot cross a tenant boundary, and that they are cleaned up with their parents.
 * All data is synthetic.
 */
let db: PGlite;
let A: TestPractice;
let B: TestPractice;
let manager: string;
let receptionist: string;
let locA2: string;
let practitionerA: string;
let practitionerB: string;

const asUser = (id: string) => <T,>(fn: () => Promise<T>) => as(db, { kind: "user", id }, fn);
const svc = <T,>(fn: () => Promise<T>) => as(db, { kind: "service" }, fn);
const q = <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  db.query<T>(sql, params);

const link = (user: string, practiceId: string, practitionerId: string, locationId: string) =>
  asUser(user)(() => q(
    "insert into practitioner_locations (practice_id, practitioner_id, location_id) values ($1, $2, $3)",
    [practiceId, practitionerId, locationId],
  ));

const linkCount = async (practitionerId: string) =>
  Number((await q<{ n: string }>("select count(*) as n from practitioner_locations where practitioner_id = $1", [practitionerId])).rows[0].n);

async function addPractitioner(practiceId: string, name: string): Promise<string> {
  const r = await svc(() => q<{ id: string }>(
    "insert into practitioners (practice_id, display_name) values ($1, $2) returning id",
    [practiceId, name],
  ));
  return r.rows[0].id;
}

beforeAll(async () => {
  db = await createTestDb();
  A = await createPracticeWithOwner(db, "Elm Street Dental");
  B = await createPracticeWithOwner(db, "Oak Lane Dental");
  const team = { practiceId: A.practiceId, managerUserId: A.userId };
  manager = await createMember(db, team, "practice_manager");
  receptionist = await createMember(db, team, "receptionist");

  const second = await svc(() => q<{ id: string }>(
    "insert into locations (practice_id, name) values ($1, 'Elm Street Annexe') returning id",
    [A.practiceId],
  ));
  locA2 = second.rows[0].id;

  practitionerA = await addPractitioner(A.practiceId, "Dr Ada Shah");
  practitionerB = await addPractitioner(B.practiceId, "Dr Ben Okafor");
});

afterAll(async () => {
  await db?.close();
});

describe("practitioner locations", () => {
  it("lets a practice manager link a practitioner to a location", async () => {
    const r = await link(manager, A.practiceId, practitionerA, A.locationId);
    expect(r.affectedRows).toBe(1);
  });

  it("supports more than one location for the same person", async () => {
    await link(manager, A.practiceId, practitionerA, locA2);
    expect(await linkCount(practitionerA)).toBe(2);
  });

  it("refuses the same link twice", async () => {
    await expect(link(manager, A.practiceId, practitionerA, A.locationId)).rejects.toThrow(/duplicate key/);
  });

  it("refuses a receptionist: linking needs practice.manage", async () => {
    await expect(link(receptionist, A.practiceId, practitionerA, A.locationId)).rejects.toThrow(/row-level security/);
  });

  it("refuses a link to another practice's location", async () => {
    await expect(link(manager, A.practiceId, practitionerA, B.locationId)).rejects.toThrow();
  });

  it("refuses a link to another practice's practitioner", async () => {
    await expect(link(manager, A.practiceId, practitionerB, A.locationId)).rejects.toThrow();
  });

  it("refuses a row whose practice_id does not match the caller's practice", async () => {
    await expect(link(manager, B.practiceId, practitionerB, B.locationId)).rejects.toThrow();
  });

  it("is readable by a receptionist, who books appointments", async () => {
    const seen = await asUser(receptionist)(() =>
      q("select location_id from practitioner_locations where practitioner_id = $1", [practitionerA]),
    );
    expect(seen.rows).toHaveLength(2);
  });

  it("does not show another practice's links", async () => {
    await svc(() => q(
      "insert into practitioner_locations (practice_id, practitioner_id, location_id) values ($1, $2, $3)",
      [B.practiceId, practitionerB, B.locationId],
    ));
    const seen = await asUser(manager)(() =>
      q("select practitioner_id from practitioner_locations where practice_id = $1", [B.practiceId]),
    );
    expect(seen.rows).toHaveLength(0);
  });

  it("lets a manager remove a link", async () => {
    const r = await asUser(manager)(() =>
      q("delete from practitioner_locations where practitioner_id = $1 and location_id = $2", [practitionerA, locA2]),
    );
    expect(r.affectedRows).toBe(1);
    expect(await linkCount(practitionerA)).toBe(1);
  });

  it("refuses a receptionist removing a link", async () => {
    const r = await asUser(receptionist)(() =>
      q("delete from practitioner_locations where practitioner_id = $1", [practitionerA]),
    );
    expect(r.affectedRows).toBe(0);
    expect(await linkCount(practitionerA)).toBe(1);
  });

  it("drops the links when the practitioner goes", async () => {
    const doomed = await addPractitioner(A.practiceId, "Dr Temp Cover");
    await link(manager, A.practiceId, doomed, A.locationId);
    expect(await linkCount(doomed)).toBe(1);
    await svc(() => q("delete from practitioners where id = $1", [doomed]));
    expect(await linkCount(doomed)).toBe(0);
  });

  it("drops the links when the location goes", async () => {
    const spare = await svc(() => q<{ id: string }>(
      "insert into locations (practice_id, name) values ($1, 'Pop-up clinic') returning id",
      [A.practiceId],
    ));
    await link(manager, A.practiceId, practitionerA, spare.rows[0].id);
    expect(await linkCount(practitionerA)).toBe(2);
    await svc(() => q("delete from locations where id = $1", [spare.rows[0].id]));
    expect(await linkCount(practitionerA)).toBe(1);
  });
});
