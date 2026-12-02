import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";
import { PERMISSIONS, ROLE_PERMISSIONS, type Permission, type Role } from "@/lib/auth/permissions";

// ---- fakes -------------------------------------------------------------------------------------
interface Rec { table: string; op: "select" | "insert" | "update" | "delete"; values?: unknown; filters: Record<string, unknown> }
const recs: Rec[] = [];
type Resp = { data: unknown; error: null | { code?: string; message: string } };
let respond: (r: Rec) => Resp = () => ({ data: { id: "new-id" }, error: null });
const rpc = vi.fn();

function chain(table: string) {
  const rec: Rec = { table, op: "select", filters: {} };
  recs.push(rec);
  const q: Record<string, unknown> = {};
  q.select = () => q;
  q.insert = (v: unknown) => { rec.op = "insert"; rec.values = v; return q; };
  q.update = (v: unknown) => { rec.op = "update"; rec.values = v; return q; };
  q.delete = () => { rec.op = "delete"; return q; };
  q.eq = (k: string, v: unknown) => { rec.filters[k] = v; return q; };
  q.single = async () => respond(rec);
  q.maybeSingle = async () => respond(rec);
  q.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(respond(rec)).then(res, rej);
  return q;
}

let signedOut = false;
let grants: ReadonlySet<Permission> = new Set(PERMISSIONS);
const session = { organisationId: "org-1", practiceId: "practice-1", role: "organisation_owner", user: { id: "user-1" }, supabase: { from: chain, rpc: (...a: unknown[]) => rpc(...a) } };
const requirePracticeContext = vi.fn();
vi.mock("server-only", () => ({}));
vi.mock("@/lib/api/auth", () => ({ requirePracticeContext: (...a: unknown[]) => requirePracticeContext(...a) }));

const listTasks = vi.fn();
const listReviews = vi.fn();
const listAudit = vi.fn();
const listTeam = vi.fn();
vi.mock("@/lib/database/patients", () => ({
  listTasks: (...a: unknown[]) => listTasks(...a), listReviews: (...a: unknown[]) => listReviews(...a),
  listAudit: (...a: unknown[]) => listAudit(...a), listTeam: (...a: unknown[]) => listTeam(...a),
}));

import { GET as listTasksRoute, POST as createTask } from "@/app/api/tasks/route";
import { PATCH as patchTask } from "@/app/api/tasks/[id]/route";
import { PATCH as patchLead } from "@/app/api/leads/[id]/route";
import { POST as addActivity } from "@/app/api/leads/[id]/activities/route";
import { GET as listReviewsRoute } from "@/app/api/patient-reviews/route";
import { POST as resolveReview } from "@/app/api/patient-reviews/[id]/resolve/route";
import { GET as auditRoute } from "@/app/api/audit-logs/route";
import { GET as teamRoute } from "@/app/api/team/route";

const ID = "3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b";
const OTHER = "9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d";
const json = (body: unknown, method = "POST") => new Request("http://x/api", { method, body: JSON.stringify(body) });
const getUrl = (url: string) => new Request(url, { method: "GET" });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) }) as never;
const without = (p: Permission) => { grants = new Set(PERMISSIONS.filter((x) => x !== p)); };
const asRole = (r: Role) => { grants = new Set(ROLE_PERMISSIONS[r]); };

beforeEach(() => {
  recs.length = 0; signedOut = false; grants = new Set(PERMISSIONS);
  respond = () => ({ data: { id: "new-id" }, error: null });
  rpc.mockReset(); rpc.mockResolvedValue({ data: null, error: null });
  for (const f of [listTasks, listReviews, listAudit, listTeam]) { f.mockReset(); f.mockResolvedValue([]); }
  requirePracticeContext.mockReset();
  requirePracticeContext.mockImplementation(async (opts?: { permission?: Permission | Permission[] }) => {
    if (signedOut) throw new ApiError(401, "unauthorized", "Authentication required");
    for (const p of [opts?.permission ?? []].flat()) if (!grants.has(p)) throw new ApiError(403, "forbidden", "Your role cannot perform this action");
    return session;
  });
});

describe("GET /api/tasks", () => {
  it("requires sign-in and patients.view", async () => {
    signedOut = true;
    expect((await listTasksRoute(getUrl("http://x/api/tasks"))).status).toBe(401);
    signedOut = false; without("patients.view");
    expect((await listTasksRoute(getUrl("http://x/api/tasks"))).status).toBe(403);
    expect(listTasks).not.toHaveBeenCalled();
  });

  it("lists open tasks by default for the session's practice and user", async () => {
    listTasks.mockResolvedValue([{ id: ID }]);
    const res = await listTasksRoute(getUrl("http://x/api/tasks?practiceId=evil"));
    expect((await res.json()).data).toEqual([{ id: ID }]);
    expect(listTasks).toHaveBeenCalledWith(session.supabase, "practice-1", "user-1", { status: "open", limit: 50, offset: 0 });
  });

  it("passes filters through and validates them", async () => {
    await listTasksRoute(getUrl(`http://x/api/tasks?status=all&assignedTo=me&patientId=${ID}&limit=10&offset=20`));
    expect(listTasks).toHaveBeenLastCalledWith(session.supabase, "practice-1", "user-1", { status: "all", assignedTo: "me", patientId: ID, limit: 10, offset: 20 });
    for (const qs of ["status=bogus", "assignedTo=somebody", "patientId=nope", "limit=0", "limit=101"]) {
      expect((await listTasksRoute(getUrl(`http://x/api/tasks?${qs}`))).status, qs).toBe(422);
    }
  });
});

describe("POST /api/tasks", () => {
  it("requires sign-in and patients.edit", async () => {
    signedOut = true;
    expect((await createTask(json({ title: "Call back" }))).status).toBe(401);
    signedOut = false; without("patients.edit");
    expect((await createTask(json({ title: "Call back" }))).status).toBe(403);
    expect(recs).toHaveLength(0);
  });

  it("validates with field paths", async () => {
    // "handover" used to be rejected here. Staff may now choose any kind the database allows
    // (UI/UX backlog 7.1), so the invalid value has to be one that is genuinely not a kind.
    const res = await createTask(json({ title: "", priority: "urgent", dueAt: "tomorrow", patientId: "nope", kind: "not_a_kind" }));
    expect(res.status).toBe(422);
    const paths = (await res.json()).error.details.map((d: { path: string }) => d.path);
    expect(paths).toEqual(expect.arrayContaining(["title", "priority", "dueAt", "patientId", "kind"]));
  });

  it("inserts with defaults; the practice, creator and dedupe key never come from the body", async () => {
    const res = await createTask(json({ title: "Call back about quote", patientId: ID, dueAt: "2027-01-05T10:00:00Z", practice_id: "evil", created_by: "evil", dedupe_key: "evil", status: "done" }));
    expect(res.status).toBe(201);
    expect((await res.json()).data).toEqual({ taskId: "new-id" });
    expect(recs.find((r) => r.op === "insert")!.values).toEqual({
      practice_id: "practice-1", patient_id: ID, lead_id: null, title: "Call back about quote", description: null,
      kind: "manual", priority: "normal", due_at: "2027-01-05T10:00:00Z", assigned_to: null,
      assigned_practitioner_id: null,
    });
  });

  it("maps an invalid assignee or a foreign patient to 422", async () => {
    respond = () => ({ data: null, error: { code: "23514", message: "assignee" } });
    expect((await createTask(json({ title: "x", assignedTo: OTHER }))).status).toBe(422);
    respond = () => ({ data: null, error: { code: "23503", message: "fk" } });
    expect((await createTask(json({ title: "x", patientId: OTHER }))).status).toBe(422);
  });
});

describe("PATCH /api/tasks/[id]", () => {
  it("requires sign-in and patients.edit; malformed ids are 404", async () => {
    signedOut = true;
    expect((await patchTask(json({ status: "done" }, "PATCH"), ctx(ID))).status).toBe(401);
    signedOut = false; without("patients.edit");
    expect((await patchTask(json({ status: "done" }, "PATCH"), ctx(ID))).status).toBe(403);
    grants = new Set(PERMISSIONS);
    expect((await patchTask(json({ status: "done" }, "PATCH"), ctx("nope"))).status).toBe(404);
  });

  it("validates the body", async () => {
    expect((await patchTask(json({}, "PATCH"), ctx(ID))).status).toBe(422);
    expect((await patchTask(json({ status: "finished" }, "PATCH"), ctx(ID))).status).toBe(422);
    expect((await patchTask(json({ title: "" }, "PATCH"), ctx(ID))).status).toBe(422);
  });

  it("updates only allowed columns, scoped to the practice, and clears nullable fields", async () => {
    const res = await patchTask(json({ status: "done", assignedTo: null, dueAt: "", patient_id: OTHER, completed_by: "evil" }, "PATCH"), ctx(ID));
    expect(res.status).toBe(200);
    const u = recs.find((r) => r.op === "update")!;
    expect(u.values).toEqual({ status: "done", assigned_to: null, due_at: null });
    expect(u.filters).toEqual({ id: ID, practice_id: "practice-1" });
  });

  it("answers 404 when nothing matched and 422 for an invalid assignee", async () => {
    respond = () => ({ data: null, error: null });
    expect((await patchTask(json({ status: "done" }, "PATCH"), ctx(ID))).status).toBe(404);
    respond = () => ({ data: null, error: { code: "23514", message: "assignee" } });
    expect((await patchTask(json({ assignedTo: OTHER }, "PATCH"), ctx(ID))).status).toBe(422);
  });
});

describe("PATCH /api/leads/[id]", () => {
  it("requires patients.edit; malformed ids are 404", async () => {
    without("patients.edit");
    expect((await patchLead(json({ status: "contacted" }, "PATCH"), ctx(ID))).status).toBe(403);
    grants = new Set(PERMISSIONS);
    expect((await patchLead(json({ status: "contacted" }, "PATCH"), ctx("nope"))).status).toBe(404);
  });

  it("validates status values and requires something to change", async () => {
    expect((await patchLead(json({}, "PATCH"), ctx(ID))).status).toBe(422);
    expect((await patchLead(json({ status: "won" }, "PATCH"), ctx(ID))).status).toBe(422);
    expect((await patchLead(json({ assignedTo: "nope" }, "PATCH"), ctx(ID))).status).toBe(422);
  });

  it("updates allowed columns only, scoped to the practice", async () => {
    const res = await patchLead(json({ status: "booked", interest: "Whitening", assignedTo: OTHER, practice_id: "evil", patient_id: "evil", closed_at: "evil" }, "PATCH"), ctx(ID));
    expect(res.status).toBe(200);
    const u = recs.find((r) => r.op === "update")!;
    expect(u.table).toBe("leads");
    expect(u.values).toEqual({ status: "booked", interest: "Whitening", assigned_to: OTHER });
    expect(u.filters).toEqual({ id: ID, practice_id: "practice-1" });
  });

  it("answers 404 when not found, 422 for a bad assignee or location", async () => {
    respond = () => ({ data: null, error: null });
    expect((await patchLead(json({ status: "lost" }, "PATCH"), ctx(ID))).status).toBe(404);
    respond = () => ({ data: null, error: { code: "23514", message: "assignee" } });
    expect((await patchLead(json({ assignedTo: OTHER }, "PATCH"), ctx(ID))).status).toBe(422);
    respond = () => ({ data: null, error: { code: "23503", message: "fk" } });
    expect((await patchLead(json({ locationId: OTHER }, "PATCH"), ctx(ID))).status).toBe(422);
  });
});

describe("POST /api/leads/[id]/activities", () => {
  it("requires sign-in and patients.edit; malformed ids are 404", async () => {
    signedOut = true;
    expect((await addActivity(json({ kind: "note", body: "x" }), ctx(ID))).status).toBe(401);
    signedOut = false; without("patients.edit");
    expect((await addActivity(json({ kind: "note", body: "x" }), ctx(ID))).status).toBe(403);
    grants = new Set(PERMISSIONS);
    expect((await addActivity(json({ kind: "note", body: "x" }), ctx("nope"))).status).toBe(404);
  });

  it("validates kind and body (status_change and appointment_request are system-written)", async () => {
    expect((await addActivity(json({ kind: "note", body: "" }), ctx(ID))).status).toBe(422);
    expect((await addActivity(json({ kind: "status_change", body: "x" }), ctx(ID))).status).toBe(422);
    expect((await addActivity(json({ kind: "note", body: "x".repeat(1001) }), ctx(ID))).status).toBe(422);
  });

  it("404s for an enquiry outside the practice, otherwise appends the activity with the practice from the session", async () => {
    respond = () => ({ data: null, error: null });
    expect((await addActivity(json({ kind: "call", body: "Left a voicemail" }), ctx(ID))).status).toBe(404);
    expect(recs.every((r) => r.op === "select")).toBe(true);

    recs.length = 0;
    respond = () => ({ data: { id: "act-1" }, error: null });
    const res = await addActivity(json({ kind: "call", body: "Left a voicemail", practice_id: "evil", created_by: "evil" }), ctx(ID));
    expect(res.status).toBe(201);
    expect((await res.json()).data).toEqual({ activityId: "act-1" });
    expect(recs.find((r) => r.op === "select")!.filters).toEqual({ id: ID, practice_id: "practice-1" });
    expect(recs.find((r) => r.op === "insert")!.values).toEqual({ practice_id: "practice-1", lead_id: ID, kind: "call", body: "Left a voicemail" });
  });
});

describe("patient match reviews", () => {
  it("GET requires patients.view and lists the practice's pending reviews", async () => {
    signedOut = true;
    expect((await listReviewsRoute()).status).toBe(401);
    signedOut = false; without("patients.view");
    expect((await listReviewsRoute()).status).toBe(403);
    grants = new Set(PERMISSIONS);
    listReviews.mockResolvedValue([{ id: ID }]);
    expect((await (await listReviewsRoute()).json()).data).toEqual([{ id: ID }]);
    expect(listReviews).toHaveBeenCalledWith(session.supabase, "practice-1");
  });

  it("resolve requires patients.edit; malformed ids are 404", async () => {
    without("patients.edit");
    expect((await resolveReview(json({ action: "dismiss" }), ctx(ID))).status).toBe(403);
    grants = new Set(PERMISSIONS);
    expect((await resolveReview(json({ action: "dismiss" }), ctx("nope"))).status).toBe(404);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("resolve validates: link needs a patient, actions are limited, merge is not offered", async () => {
    const link = await resolveReview(json({ action: "link" }), ctx(ID));
    expect(link.status).toBe(422);
    expect((await link.json()).error.details[0].path).toBe("patientId");
    expect((await resolveReview(json({ action: "merge", patientId: OTHER }), ctx(ID))).status).toBe(422);
    expect((await resolveReview(json({ action: "link", patientId: "nope" }), ctx(ID))).status).toBe(422);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("resolve calls the database function and returns its result", async () => {
    rpc.mockResolvedValue({ data: { review_id: ID, action: "link", patient_id: OTHER, conflicts: ["last_name"] }, error: null });
    const res = await resolveReview(json({ action: "link", patientId: OTHER, practice_id: "evil" }), ctx(ID));
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ action: "link", conflicts: ["last_name"] });
    expect(rpc).toHaveBeenCalledWith("resolve_patient_match_review", { p_review_id: ID, p_action: "link", p_patient_id: OTHER });
    await resolveReview(json({ action: "dismiss" }), ctx(ID));
    expect(rpc).toHaveBeenLastCalledWith("resolve_patient_match_review", { p_review_id: ID, p_action: "dismiss", p_patient_id: null });
  });

  it("resolve maps database errors: already resolved 409, not a candidate 422, no access 403", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "23505", message: "already resolved" } });
    expect((await resolveReview(json({ action: "create" }), ctx(ID))).status).toBe(409);
    rpc.mockResolvedValue({ data: null, error: { code: "22023", message: "not a candidate" } });
    expect((await resolveReview(json({ action: "link", patientId: OTHER }), ctx(ID))).status).toBe(422);
    rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "no" } });
    expect((await resolveReview(json({ action: "dismiss" }), ctx(ID))).status).toBe(403);
  });
});

describe("GET /api/audit-logs", () => {
  const url = (qs = "") => `http://x/api/audit-logs${qs}`;

  it("needs audit.view: managers and owners only", async () => {
    for (const role of ["receptionist", "dentist", "admin_staff"] as const) {
      asRole(role);
      expect((await auditRoute(getUrl(url()))).status, role).toBe(403);
    }
    expect(listAudit).not.toHaveBeenCalled();
    for (const role of ["practice_manager", "organisation_owner"] as const) {
      asRole(role);
      expect((await auditRoute(getUrl(url()))).status, role).toBe(200);
    }
    signedOut = true;
    expect((await auditRoute(getUrl(url()))).status).toBe(401);
  });

  it("passes filters and paging for the session's practice only", async () => {
    await auditRoute(getUrl(url(`?entityType=patient&entityId=${ID}&action=patient.view&limit=20&offset=40&practice_id=evil`)));
    expect(listAudit).toHaveBeenCalledWith(session.supabase, "practice-1", { entityType: "patient", entityId: ID, action: "patient.view", limit: 20, offset: 40 });
  });

  it("validates the query", async () => {
    expect((await auditRoute(getUrl(url("?entityId=nope")))).status).toBe(422);
    expect((await auditRoute(getUrl(url("?limit=1000")))).status).toBe(422);
  });
});

describe("GET /api/team", () => {
  it("requires sign-in and patients.view, and lists the practice's team using the session's organisation", async () => {
    signedOut = true;
    expect((await teamRoute()).status).toBe(401);
    signedOut = false; without("patients.view");
    expect((await teamRoute()).status).toBe(403);
    grants = new Set(PERMISSIONS);
    listTeam.mockResolvedValue([{ userId: "user-1", name: "Sam", email: "sam@example.com", role: "organisation_owner", roleLabel: "Organisation owner" }]);
    const res = await teamRoute();
    expect((await res.json()).data).toHaveLength(1);
    expect(listTeam).toHaveBeenCalledWith(session.supabase, "practice-1", "org-1");
  });
});
