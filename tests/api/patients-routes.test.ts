import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";
import { PERMISSIONS, type Permission } from "@/lib/auth/permissions";

// ---- fakes -------------------------------------------------------------------------------------
interface Rec { table: string; op: "select" | "insert" | "update" | "delete" | "upsert"; values?: unknown; filters: Record<string, unknown> }
const recs: Rec[] = [];
let respond: (r: Rec) => { data: unknown; error: null | { code?: string; message: string } } = () => ({ data: null, error: null });

function chain(table: string) {
  const rec: Rec = { table, op: "select", filters: {} };
  recs.push(rec);
  const q: Record<string, unknown> = {};
  q.select = () => q;
  q.insert = (v: unknown) => { rec.op = "insert"; rec.values = v; return q; };
  q.update = (v: unknown) => { rec.op = "update"; rec.values = v; return q; };
  q.upsert = (v: unknown) => { rec.op = "upsert"; rec.values = v; return q; };
  q.delete = () => { rec.op = "delete"; return q; };
  q.eq = (k: string, v: unknown) => { rec.filters[k] = v; return q; };
  q.single = async () => respond(rec);
  q.maybeSingle = async () => respond(rec);
  q.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(respond(rec)).then(res, rej);
  return q;
}

let signedOut = false;
let grants = new Set<Permission>(PERMISSIONS);
const session = { organisationId: "org-1", practiceId: "practice-1", role: "organisation_owner", user: { id: "user-1" }, supabase: { from: chain, rpc: vi.fn() } };
const requirePracticeContext = vi.fn();
vi.mock("server-only", () => ({}));
vi.mock("@/lib/api/auth", () => ({ requirePracticeContext: (...a: unknown[]) => requirePracticeContext(...a) }));

const listPatients = vi.fn();
const getPatientDetail = vi.fn();
const logPatientView = vi.fn();
const getTimeline = vi.fn();
vi.mock("@/lib/database/patients", () => ({
  listPatients: (...a: unknown[]) => listPatients(...a), getPatientDetail: (...a: unknown[]) => getPatientDetail(...a),
  logPatientView: (...a: unknown[]) => logPatientView(...a), getTimeline: (...a: unknown[]) => getTimeline(...a),
}));
const intakePatient = vi.fn();
const createConfirmedPatient = vi.fn();
vi.mock("@/lib/patients/intake", async (orig) => ({
  ...(await orig<typeof import("@/lib/patients/intake")>()),
  intakePatient: (...a: unknown[]) => intakePatient(...a), createConfirmedPatient: (...a: unknown[]) => createConfirmedPatient(...a),
}));

import { GET as listRoute, POST as createRoute } from "@/app/api/patients/route";
import { GET as getRoute, PATCH as patchRoute } from "@/app/api/patients/[id]/route";
import { GET as timelineRoute } from "@/app/api/patients/[id]/timeline/route";

const ID = "3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b";
const req = (body?: unknown, url = "http://x/api/patients", method = "POST") => new Request(url, { method, body: body === undefined ? undefined : JSON.stringify(body) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) }) as never;
const without = (p: Permission) => { grants = new Set(PERMISSIONS.filter((x) => x !== p)); };

beforeEach(() => {
  recs.length = 0; respond = () => ({ data: { id: ID }, error: null });
  signedOut = false; grants = new Set(PERMISSIONS);
  for (const f of [listPatients, getPatientDetail, logPatientView, getTimeline, intakePatient, createConfirmedPatient]) f.mockReset();
  requirePracticeContext.mockReset();
  requirePracticeContext.mockImplementation(async (opts?: { permission?: Permission | Permission[] }) => {
    if (signedOut) throw new ApiError(401, "unauthorized", "Authentication required");
    for (const p of [opts?.permission ?? []].flat()) if (!grants.has(p)) throw new ApiError(403, "forbidden", "Your role cannot perform this action");
    return session;
  });
});

describe("GET /api/patients", () => {
  it("requires sign-in and patients.view", async () => {
    signedOut = true;
    expect((await listRoute(req(undefined, "http://x/api/patients", "GET"))).status).toBe(401);
    signedOut = false; without("patients.view");
    expect((await listRoute(req(undefined, "http://x/api/patients", "GET"))).status).toBe(403);
    expect(listPatients).not.toHaveBeenCalled();
  });

  it("searches with the practice from the session and the parsed query", async () => {
    listPatients.mockResolvedValue([{ id: ID }]);
    const res = await listRoute(req(undefined, "http://x/api/patients?q=smith&status=active&limit=10&offset=5", "GET"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: [{ id: ID }] });
    expect(requirePracticeContext).toHaveBeenCalledWith({ permission: "patients.view" });
    expect(listPatients).toHaveBeenCalledWith(session.supabase, "practice-1", { q: "smith", status: "active", limit: 10, offset: 5 });
  });

  it("applies defaults and ignores a practice id in the query string", async () => {
    listPatients.mockResolvedValue([]);
    await listRoute(req(undefined, "http://x/api/patients?practiceId=evil&practice_id=evil", "GET"));
    expect(listPatients).toHaveBeenCalledWith(session.supabase, "practice-1", { limit: 25, offset: 0 });
  });

  it("rejects an unknown status and an oversized page with 422", async () => {
    expect((await listRoute(req(undefined, "http://x/api/patients?status=deleted", "GET"))).status).toBe(422);
    expect((await listRoute(req(undefined, "http://x/api/patients?limit=500", "GET"))).status).toBe(422);
    expect(listPatients).not.toHaveBeenCalled();
  });
});

describe("POST /api/patients", () => {
  const valid = { firstName: "Alice", lastName: "Synthetic", preferredName: null, dateOfBirth: "1985-03-02", mobile: "07912 345678", email: "Alice@Example.com" };

  it("requires sign-in and patients.edit", async () => {
    signedOut = true;
    expect((await createRoute(req(valid))).status).toBe(401);
    signedOut = false; without("patients.edit");
    expect((await createRoute(req(valid))).status).toBe(403);
    expect(intakePatient).not.toHaveBeenCalled();
  });

  it("validates input with field paths", async () => {
    const res = await createRoute(req({ firstName: "", lastName: "", dateOfBirth: "2999-01-01", mobile: "12", email: "nope" }));
    expect(res.status).toBe(422);
    const paths = (await res.json()).error.details.map((d: { path: string }) => d.path);
    expect(paths).toEqual(expect.arrayContaining(["dateOfBirth", "mobile", "email"]));
    expect((await createRoute(req({ firstName: null, lastName: null, preferredName: null, mobile: "07912 345678" }))).status).toBe(422);       // no name at all
    expect(intakePatient).not.toHaveBeenCalled();
  });

  it("creates a patient when there is no possible duplicate; the practice and source come from the server, never the body", async () => {
    intakePatient.mockResolvedValue({ outcome: "created", patientId: ID });
    const res = await createRoute(req({ ...valid, practiceId: "evil", practice_id: "evil", organisation_id: "evil", source: "csv_import", wa_id: "1", opted_out: true }));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ data: { patientId: ID } });
    const [db, practiceId, incoming, opts] = intakePatient.mock.calls[0];
    expect(db).toBe(session.supabase);
    expect(practiceId).toBe("practice-1");
    expect(opts).toEqual({ source: "manual", mode: "interactive", status: "active" });
    expect(incoming).toMatchObject({ firstName: "Alice", lastName: "Synthetic", dateOfBirth: "1985-03-02", mobile: "+447912345678", email: "alice@example.com" });
    expect(JSON.stringify(intakePatient.mock.calls[0])).not.toContain("evil");
  });

  it("answers 409 possible_duplicate with the candidates and creates nothing", async () => {
    intakePatient.mockResolvedValue({
      outcome: "review",
      candidates: [{ tier: "uncertain", score: 65, reasons: ["Same phone number"], patient: { id: ID, firstName: "Alicia", lastName: "Synthetic", name: null, waId: null, dateOfBirth: "1985-03-02", status: "active", phones: [], emails: [], externalIds: [] } }],
    });
    const res = await createRoute(req(valid));
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.error).toMatchObject({ code: "possible_duplicate", message: "This may be a patient you already have" });
    expect(body.error.details).toEqual([{ patientId: ID, displayName: "Alicia Synthetic", dateOfBirth: "1985-03-02", status: "active", score: 65, reasons: ["Same phone number"] }]);
    expect(createConfirmedPatient).not.toHaveBeenCalled();
  });

  it("creates the patient once a person has confirmed it is not a duplicate", async () => {
    createConfirmedPatient.mockResolvedValue(ID);
    const res = await createRoute(req({ ...valid, confirmNotDuplicate: true, status: "enquiry" }));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ data: { patientId: ID } });
    expect(intakePatient).not.toHaveBeenCalled();
    const [db, practiceId, payload] = createConfirmedPatient.mock.calls[0];
    expect(db).toBe(session.supabase);
    expect(practiceId).toBe("practice-1");
    expect(payload).toMatchObject({ first_name: "Alice", last_name: "Synthetic", source: "manual", status: "enquiry", mobile: "+447912345678" });
  });

  it("rejects a status other than enquiry/active at creation", async () => {
    expect((await createRoute(req({ ...valid, status: "archived" }))).status).toBe(422);
  });
});

describe("GET /api/patients/[id]", () => {
  it("requires sign-in and patients.view", async () => {
    signedOut = true;
    expect((await getRoute(req(), ctx(ID))).status).toBe(401);
    signedOut = false; without("patients.view");
    expect((await getRoute(req(), ctx(ID))).status).toBe(403);
    expect(getPatientDetail).not.toHaveBeenCalled();
  });

  it("answers 404 for a malformed id without touching the database", async () => {
    expect((await getRoute(req(), ctx("not-a-uuid"))).status).toBe(404);
    expect(getPatientDetail).not.toHaveBeenCalled();
  });

  it("answers 404 when the patient is not in this practice, and writes no audit entry", async () => {
    getPatientDetail.mockResolvedValue(null);
    expect((await getRoute(req(), ctx(ID))).status).toBe(404);
    expect(logPatientView).not.toHaveBeenCalled();
  });

  it("returns the profile and audits the view for the caller's practice", async () => {
    getPatientDetail.mockResolvedValue({ id: ID, displayName: "Alice Synthetic" });
    const res = await getRoute(req(), ctx(ID));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { id: ID, displayName: "Alice Synthetic" } });
    expect(getPatientDetail).toHaveBeenCalledWith(session.supabase, "practice-1", ID);
    expect(logPatientView).toHaveBeenCalledWith(session.supabase, "practice-1", ID);
  });

  it("fails closed: if the audit entry cannot be written, nothing is returned", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    getPatientDetail.mockResolvedValue({ id: ID, displayName: "Alice Synthetic" });
    logPatientView.mockRejectedValue(new Error("audit write failed"));
    const res = await getRoute(req(), ctx(ID));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("Alice");
  });
});

describe("PATCH /api/patients/[id]", () => {
  it("requires sign-in and patients.edit", async () => {
    signedOut = true;
    expect((await patchRoute(req({ status: "active" }), ctx(ID))).status).toBe(401);
    signedOut = false; without("patients.edit");
    expect((await patchRoute(req({ status: "active" }), ctx(ID))).status).toBe(403);
  });

  it("validates: at least one field, a real status, a real date", async () => {
    expect((await patchRoute(req({}), ctx(ID))).status).toBe(422);
    expect((await patchRoute(req({ status: "deleted" }), ctx(ID))).status).toBe(422);
    expect((await patchRoute(req({ dateOfBirth: "1850-01-01" }), ctx(ID))).status).toBe(422);
    expect(recs).toHaveLength(0);
  });

  it("answers 404 for a malformed id or a patient outside the practice", async () => {
    expect((await patchRoute(req({ status: "active" }), ctx("nope"))).status).toBe(404);
    respond = () => ({ data: null, error: null });
    expect((await patchRoute(req({ status: "active" }), ctx(ID))).status).toBe(404);
    expect(getPatientDetail).not.toHaveBeenCalled();
  });

  it("updates only whitelisted columns, scoped to the practice, and returns the profile", async () => {
    getPatientDetail.mockResolvedValue({ id: ID, displayName: "Alice Renamed" });
    const res = await patchRoute(req({
      lastName: "Renamed", status: "inactive", dateOfBirth: "", practice_id: "evil", wa_id: "1", opted_out: true, source: "manual",
    }), ctx(ID));
    expect(res.status).toBe(200);
    const update = recs.find((r) => r.op === "update")!;
    expect(update.table).toBe("patients");
    expect(update.values).toEqual({ last_name: "Renamed", status: "inactive", date_of_birth: null });
    expect(update.filters).toEqual({ id: ID, practice_id: "practice-1" });
    expect((await res.json()).data.displayName).toBe("Alice Renamed");
  });

  it("maps a database check violation to 422", async () => {
    respond = () => ({ data: null, error: { code: "23514", message: "check" } });
    expect((await patchRoute(req({ status: "active" }), ctx(ID))).status).toBe(422);
  });
});

describe("GET /api/patients/[id]/timeline", () => {
  const url = (qs = "") => `http://x/api/patients/${ID}/timeline${qs}`;

  it("requires sign-in and patients.view", async () => {
    signedOut = true;
    expect((await timelineRoute(req(undefined, url(), "GET"), ctx(ID))).status).toBe(401);
    signedOut = false; without("patients.view");
    expect((await timelineRoute(req(undefined, url(), "GET"), ctx(ID))).status).toBe(403);
  });

  it("answers 404 for a malformed id or a patient outside the practice, and never queries the timeline", async () => {
    expect((await timelineRoute(req(undefined, url(), "GET"), ctx("nope"))).status).toBe(404);
    respond = () => ({ data: null, error: null });
    expect((await timelineRoute(req(undefined, url(), "GET"), ctx(ID))).status).toBe(404);
    expect(getTimeline).not.toHaveBeenCalled();
  });

  it("returns the timeline with paging and rejects an oversized page", async () => {
    getTimeline.mockResolvedValue([{ kind: "message_in" }]);
    const res = await timelineRoute(req(undefined, url("?limit=20&offset=40"), "GET"), ctx(ID));
    expect(res.status).toBe(200);
    expect(getTimeline).toHaveBeenCalledWith(session.supabase, ID, { limit: 20, offset: 40 });
    expect(recs[0].filters).toEqual({ practice_id: "practice-1", id: ID });
    expect((await timelineRoute(req(undefined, url("?limit=5000"), "GET"), ctx(ID))).status).toBe(422);
  });
});
