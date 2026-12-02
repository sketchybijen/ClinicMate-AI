import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { as, createMember, createPracticeWithOwner, createTestDb, type TestPractice } from "../helpers/pg";

/**
 * follow_up_tasks.origin and assigned_practitioner_id against the real migrations (UI/UX backlog
 * 7.1, 7.2). Staff may now pick any task kind, so the kind no longer says who created a task;
 * these tests prove origin does, and that a staff member cannot forge it. All data is synthetic.
 */
let db: PGlite;
let A: TestPractice;
let B: TestPractice;
let manager: string;
let receptionist: string;
let practitioner: string;
let retiredPractitioner: string;
let practitionerB: string;

const asUser = (id: string) => <T,>(fn: () => Promise<T>) => as(db, { kind: "user", id }, fn);
const svc = <T,>(fn: () => Promise<T>) => as(db, { kind: "service" }, fn);
const q = <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  db.query<T>(sql, params);

/** Create a task the way a browser session does: through the granted columns only. */
const addTask = (user: string, practiceId: string, fields: Record<string, unknown> = {}) => {
  const row = { practice_id: practiceId, title: "Chase the lab", kind: "manual", ...fields };
  const cols = Object.keys(row);
  return asUser(user)(() => q<{ id: string }>(
    `insert into follow_up_tasks (${cols.join(", ")}) values (${cols.map((_, i) => `$${i + 1}`).join(", ")}) returning id`,
    Object.values(row),
  ));
};

const originOf = async (id: string) =>
  (await q<{ origin: string }>("select origin from follow_up_tasks where id = $1", [id])).rows[0].origin;

beforeAll(async () => {
  db = await createTestDb();
  A = await createPracticeWithOwner(db, "Elm Street Dental");
  B = await createPracticeWithOwner(db, "Oak Lane Dental");
  const team = { practiceId: A.practiceId, managerUserId: A.userId };
  manager = await createMember(db, team, "practice_manager");
  receptionist = await createMember(db, team, "receptionist");

  const made = await svc(() => q<{ id: string }>(
    `insert into practitioners (practice_id, display_name, is_active) values
       ($1, 'Dr Ada Shah', true), ($1, 'Dr Gone Away', false) returning id`,
    [A.practiceId],
  ));
  practitioner = made.rows[0].id;
  retiredPractitioner = made.rows[1].id;
  practitionerB = (await svc(() => q<{ id: string }>(
    "insert into practitioners (practice_id, display_name) values ($1, 'Dr Ben Okafor') returning id", [B.practiceId],
  ))).rows[0].id;
});

afterAll(async () => {
  await db?.close();
});

describe("task origin", () => {
  it("marks a task a person created as staff", async () => {
    const r = await addTask(manager, A.practiceId);
    expect(await originOf(r.rows[0].id)).toBe("staff");
  });

  it("marks a task with a dedupe key as automatic, which is how the engine writes them", async () => {
    const r = await svc(() => q<{ id: string }>(
      "insert into follow_up_tasks (practice_id, title, kind, dedupe_key) values ($1, 'Reply to an unanswered message', 'unanswered_enquiry', 'unanswered:1') returning id",
      [A.practiceId],
    ));
    expect(await originOf(r.rows[0].id)).toBe("automation");
  });

  it("still records staff origin when a person picks a kind the engine also uses", async () => {
    // This is the case backlog 7.1 creates: kind alone can no longer tell them apart.
    const r = await addTask(manager, A.practiceId, { kind: "unanswered_enquiry" });
    expect(await originOf(r.rows[0].id)).toBe("staff");
  });

  it("does not let a staff member file their own task as automatic", async () => {
    // origin is not granted to authenticated, so the insert is refused outright.
    await expect(addTask(manager, A.practiceId, { origin: "automation" })).rejects.toThrow(/permission denied/i);
  });

  it("does not let a staff member set a dedupe key to fake one either", async () => {
    await expect(addTask(manager, A.practiceId, { dedupe_key: "forged:1" })).rejects.toThrow(/permission denied/i);
  });

  it("does not let a staff member rewrite origin afterwards", async () => {
    const r = await addTask(manager, A.practiceId);
    await expect(
      asUser(manager)(() => q("update follow_up_tasks set origin = 'automation' where id = $1", [r.rows[0].id])),
    ).rejects.toThrow(/permission denied/i);
  });

  it("accepts every kind the engine uses", async () => {
    const kinds = ["manual", "unanswered_enquiry", "treatment_follow_up", "recall", "cancellation_follow_up",
      "appointment_request", "handover", "new_lead", "awaiting_patient", "other"];
    for (const kind of kinds) {
      const r = await addTask(manager, A.practiceId, { kind });
      expect(r.rows, kind).toHaveLength(1);
    }
  });
});

describe("practitioner assignment", () => {
  it("assigns a task to an active practitioner", async () => {
    const r = await addTask(manager, A.practiceId, { assigned_practitioner_id: practitioner });
    const row = (await q<{ assigned_practitioner_id: string }>(
      "select assigned_practitioner_id from follow_up_tasks where id = $1", [r.rows[0].id],
    )).rows[0];
    expect(row.assigned_practitioner_id).toBe(practitioner);
  });

  it("refuses a practitioner who is no longer active", async () => {
    await expect(addTask(manager, A.practiceId, { assigned_practitioner_id: retiredPractitioner }))
      .rejects.toThrow(/not active in this practice/);
  });

  it("refuses another practice's practitioner", async () => {
    await expect(addTask(manager, A.practiceId, { assigned_practitioner_id: practitionerB })).rejects.toThrow();
  });

  it("can carry both a staff assignee and a practitioner", async () => {
    const r = await addTask(manager, A.practiceId, { assigned_to: receptionist, assigned_practitioner_id: practitioner });
    const row = (await q<{ assigned_to: string; assigned_practitioner_id: string }>(
      "select assigned_to, assigned_practitioner_id from follow_up_tasks where id = $1", [r.rows[0].id],
    )).rows[0];
    expect(row).toMatchObject({ assigned_to: receptionist, assigned_practitioner_id: practitioner });
  });

  it("lets a receptionist reassign, since assignment needs patients.edit", async () => {
    const r = await addTask(manager, A.practiceId);
    const u = await asUser(receptionist)(() =>
      q("update follow_up_tasks set assigned_practitioner_id = $1 where id = $2", [practitioner, r.rows[0].id]),
    );
    expect(u.affectedRows).toBe(1);
  });

  it("clears the assignment rather than deleting the task when a practitioner is removed", async () => {
    const spare = (await svc(() => q<{ id: string }>(
      "insert into practitioners (practice_id, display_name) values ($1, 'Dr Locum') returning id", [A.practiceId],
    ))).rows[0].id;
    const r = await addTask(manager, A.practiceId, { assigned_practitioner_id: spare });
    await svc(() => q("delete from practitioners where id = $1", [spare]));
    const row = (await q<{ assigned_practitioner_id: string | null; title: string }>(
      "select assigned_practitioner_id, title from follow_up_tasks where id = $1", [r.rows[0].id],
    )).rows[0];
    expect(row.assigned_practitioner_id).toBeNull();
    expect(row.title).toBe("Chase the lab");
  });
});
