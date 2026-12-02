import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createMember, createPracticeWithOwner, createTestDb, type TestPractice } from "../helpers/pg";

/**
 * practitioner_working_hours against the real migrations: the weekly pattern, who may change it,
 * and the constraints that keep it honest. All data is synthetic.
 */
let db: PGlite;
let A: TestPractice;
let B: TestPractice;
let manager: string;
let receptionist: string;
let locA2: string;
let practitioner: string;

const asUser = (id: string) => <T,>(fn: () => Promise<T>) => as(db, { kind: "user", id }, fn);
const svc = <T,>(fn: () => Promise<T>) => as(db, { kind: "service" }, fn);
const q = <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  db.query<T>(sql, params);

const addHours = (user: string, p: { practiceId: string; practitionerId: string; locationId: string; weekday?: string; from?: string; to?: string }) =>
  asUser(user)(() => q(
    "insert into practitioner_working_hours (practice_id, practitioner_id, location_id, weekday, starts_at, ends_at) values ($1, $2, $3, $4, $5, $6)",
    [p.practiceId, p.practitionerId, p.locationId, p.weekday ?? "mon", p.from ?? "09:00", p.to ?? "17:00"],
  ));

const hoursCount = async (practitionerId: string) =>
  Number((await q<{ n: string }>("select count(*) as n from practitioner_working_hours where practitioner_id = $1", [practitionerId])).rows[0].n);

beforeAll(async () => {
  db = await createTestDb();
  A = await createPracticeWithOwner(db, "Elm Street Dental");
  B = await createPracticeWithOwner(db, "Oak Lane Dental");
  const team = { practiceId: A.practiceId, managerUserId: A.userId };
  manager = await createMember(db, team, "practice_manager");
  receptionist = await createMember(db, team, "receptionist");

  locA2 = (await svc(() => q<{ id: string }>(
    "insert into locations (practice_id, name) values ($1, 'Elm Street Annexe') returning id", [A.practiceId],
  ))).rows[0].id;

  practitioner = (await svc(() => q<{ id: string }>(
    "insert into practitioners (practice_id, display_name) values ($1, 'Dr Ada Shah') returning id", [A.practiceId],
  ))).rows[0].id;

  await svc(() => q(
    "insert into practitioner_locations (practice_id, practitioner_id, location_id) values ($1, $2, $3)",
    [A.practiceId, practitioner, A.locationId],
  ));
});

afterAll(async () => {
  await db?.close();
});

describe("practitioner working hours", () => {
  it("lets a practice manager record a weekly shift", async () => {
    const r = await addHours(manager, { practiceId: A.practiceId, practitionerId: practitioner, locationId: A.locationId });
    expect(r.affectedRows).toBe(1);
  });

  it("allows two shifts in one day, such as a morning and an evening list", async () => {
    await svc(() => q("delete from practitioner_working_hours where practitioner_id = $1", [practitioner]));
    await addHours(manager, { practiceId: A.practiceId, practitionerId: practitioner, locationId: A.locationId, from: "09:00", to: "12:00" });
    await addHours(manager, { practiceId: A.practiceId, practitionerId: practitioner, locationId: A.locationId, from: "14:00", to: "19:00" });
    expect(await hoursCount(practitioner)).toBe(2);
  });

  it("refuses the same shift twice: re-saving is a mistake, not a second shift", async () => {
    await expect(
      addHours(manager, { practiceId: A.practiceId, practitionerId: practitioner, locationId: A.locationId, from: "09:00", to: "12:00" }),
    ).rejects.toThrow(/practitioner_working_hours_unique|duplicate key/);
  });

  it("refuses an end that is not after the start", async () => {
    await expect(
      addHours(manager, { practiceId: A.practiceId, practitionerId: practitioner, locationId: A.locationId, weekday: "tue", from: "17:00", to: "09:00" }),
    ).rejects.toThrow(/practitioner_working_hours_order/);
    await expect(
      addHours(manager, { practiceId: A.practiceId, practitionerId: practitioner, locationId: A.locationId, weekday: "tue", from: "09:00", to: "09:00" }),
    ).rejects.toThrow(/practitioner_working_hours_order/);
  });

  it("refuses a day that is not a weekday name", async () => {
    await expect(
      addHours(manager, { practiceId: A.practiceId, practitionerId: practitioner, locationId: A.locationId, weekday: "funday" }),
    ).rejects.toThrow();
  });

  it("refuses hours at a location the practitioner is not linked to", async () => {
    // The foreign key is onto practitioner_locations, so this is impossible by construction.
    await expect(
      addHours(manager, { practiceId: A.practiceId, practitionerId: practitioner, locationId: locA2, weekday: "wed" }),
    ).rejects.toThrow();
  });

  it("accepts them once the location is linked", async () => {
    await svc(() => q(
      "insert into practitioner_locations (practice_id, practitioner_id, location_id) values ($1, $2, $3)",
      [A.practiceId, practitioner, locA2],
    ));
    const r = await addHours(manager, { practiceId: A.practiceId, practitionerId: practitioner, locationId: locA2, weekday: "wed" });
    expect(r.affectedRows).toBe(1);
  });

  it("refuses a receptionist writing hours", async () => {
    await expect(
      addHours(receptionist, { practiceId: A.practiceId, practitionerId: practitioner, locationId: A.locationId, weekday: "thu" }),
    ).rejects.toThrow(/row-level security/);
  });

  it("lets a receptionist read them, since they book appointments", async () => {
    const seen = await asUser(receptionist)(() =>
      q("select weekday from practitioner_working_hours where practitioner_id = $1", [practitioner]),
    );
    expect(seen.rows.length).toBeGreaterThan(0);
  });

  it("does not show another practice's hours", async () => {
    const seen = await asUser(manager)(() =>
      q("select weekday from practitioner_working_hours where practice_id = $1", [B.practiceId]),
    );
    expect(seen.rows).toHaveLength(0);
  });

  it("lets a manager change a shift and stamps updated_at", async () => {
    const before = (await q<{ id: string; updated_at: Date }>(
      "select id, updated_at from practitioner_working_hours where practitioner_id = $1 order by starts_at limit 1", [practitioner],
    )).rows[0];
    const r = await asUser(manager)(() =>
      q("update practitioner_working_hours set ends_at = '13:00' where id = $1", [before.id]),
    );
    expect(r.affectedRows).toBe(1);
    const after = (await q<{ ends_at: string; updated_at: Date }>(
      "select ends_at, updated_at from practitioner_working_hours where id = $1", [before.id],
    )).rows[0];
    expect(after.ends_at).toBe("13:00:00");
    expect(new Date(after.updated_at).getTime()).toBeGreaterThanOrEqual(new Date(before.updated_at).getTime());
  });

  it("takes the hours with the location link when it is removed", async () => {
    expect(await hoursCount(practitioner)).toBeGreaterThan(0);
    await asUser(manager)(() =>
      q("delete from practitioner_locations where practitioner_id = $1 and location_id = $2", [practitioner, locA2]),
    );
    const left = await q<{ location_id: string }>(
      "select location_id from practitioner_working_hours where practitioner_id = $1", [practitioner],
    );
    expect(left.rows.every((r) => r.location_id !== locA2)).toBe(true);
  });

  it("takes the hours with the practitioner", async () => {
    await svc(() => q("delete from practitioners where id = $1", [practitioner]));
    expect(await hoursCount(practitioner)).toBe(0);
  });
});
