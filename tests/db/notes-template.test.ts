import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createMember, createPracticeWithOwner, createTestDb, type TestPractice } from "../helpers/pg";

/**
 * The appointment notes template on practice_settings, against the real migrations: who may change
 * it, that it cannot leak between practices, and that the column constraint holds. All data is
 * synthetic.
 */
let db: PGlite;
let A: TestPractice;
let B: TestPractice;
let manager: string;
let receptionist: string;
let dentist: string;

const asUser = (id: string) => <T,>(fn: () => Promise<T>) => as(db, { kind: "user", id }, fn);
const q = <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  db.query<T>(sql, params);

const setTemplate = (user: string, practiceId: string, value: string | null) =>
  asUser(user)(() => q("update practice_settings set appointment_notes_template = $1 where practice_id = $2", [value, practiceId]));

const readTemplate = async (practiceId: string) =>
  (await q<{ appointment_notes_template: string | null }>(
    "select appointment_notes_template from practice_settings where practice_id = $1",
    [practiceId],
  )).rows[0].appointment_notes_template;

beforeAll(async () => {
  db = await createTestDb();
  A = await createPracticeWithOwner(db, "Elm Street Dental");
  B = await createPracticeWithOwner(db, "Oak Lane Dental");
  const team = { practiceId: A.practiceId, managerUserId: A.userId };
  manager = await createMember(db, team, "practice_manager");
  receptionist = await createMember(db, team, "receptionist");
  dentist = await createMember(db, team, "dentist");
});

afterAll(async () => {
  await db?.close();
});

describe("appointment notes template", () => {
  it("starts unset, so the application falls back to the built-in default", async () => {
    expect(await readTemplate(A.practiceId)).toBeNull();
  });

  it("lets a practice manager set it", async () => {
    const r = await setTemplate(manager, A.practiceId, "Reason for visit:\nBooked by:");
    expect(r.affectedRows).toBe(1);
    expect(await readTemplate(A.practiceId)).toBe("Reason for visit:\nBooked by:");
  });

  it("refuses a receptionist and a dentist: changing it needs practice.manage", async () => {
    for (const user of [receptionist, dentist]) {
      const r = await setTemplate(user, A.practiceId, "Should not stick");
      expect(r.affectedRows).toBe(0);
    }
    expect(await readTemplate(A.practiceId)).toBe("Reason for visit:\nBooked by:");
  });

  it("keeps an empty template, which means the practice wants no prefill", async () => {
    await setTemplate(manager, A.practiceId, "");
    expect(await readTemplate(A.practiceId)).toBe("");
  });

  it("can be reset to null, which restores the default", async () => {
    await setTemplate(manager, A.practiceId, null);
    expect(await readTemplate(A.practiceId)).toBeNull();
  });

  it("does not reach another practice: a manager of A cannot touch B", async () => {
    const r = await setTemplate(manager, B.practiceId, "Written by the wrong practice");
    expect(r.affectedRows).toBe(0);
    expect(await readTemplate(B.practiceId)).toBeNull();
  });

  it("is readable by any member of the practice, since the booking form prefills it", async () => {
    await setTemplate(manager, A.practiceId, "Reason for visit:");
    const seen = await asUser(receptionist)(() =>
      q<{ appointment_notes_template: string | null }>(
        "select appointment_notes_template from practice_settings where practice_id = $1",
        [A.practiceId],
      ),
    );
    expect(seen.rows[0].appointment_notes_template).toBe("Reason for visit:");
  });

  it("is not readable from another practice", async () => {
    const seen = await asUser(manager)(() =>
      q("select appointment_notes_template from practice_settings where practice_id = $1", [B.practiceId]),
    );
    expect(seen.rows).toHaveLength(0);
  });

  it("rejects a template longer than the column allows", async () => {
    await expect(setTemplate(manager, A.practiceId, "x".repeat(2001))).rejects.toThrow(
      /appointment_notes_template/,
    );
  });
});
