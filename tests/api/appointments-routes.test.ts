import { beforeEach, describe, expect, it, vi } from "vitest";
import { roleHasPermission, type Permission, type Role } from "@/lib/auth/permissions";
import { ApiError } from "@/lib/api/errors";

const PRACTICE = "11111111-1111-4111-8111-111111111111";
const PATIENT = "22222222-2222-4222-8222-222222222222";
const LOC = "33333333-3333-4333-8333-333333333333";
const APPT = "44444444-4444-4444-8444-444444444444";
const PRAC = "55555555-5555-4555-8555-555555555555";
let role: Role = "receptionist";
let signedIn = true;
let tables: Record<string, { data: unknown; error?: { code?: string; message: string } | null }> = {};
const calls: { table: string; op: string; values?: unknown }[] = [];
const filters: unknown[][] = [];

function chain(table: string) {
  let op = "select"; let values: unknown;
  const q: Record<string, unknown> = {};
  for (const m of ["select", "order", "limit", "lt", "gt", "in"]) q[m] = () => q;
  q.eq = (...a: unknown[]) => { filters.push([table, ...a]); return q; };
  q.insert = (v: unknown) => { op = "insert"; values = v; return q; };
  q.update = (v: unknown) => { op = "update"; values = v; return q; };
  q.delete = () => { op = "delete"; return q; };
  const resolve = () => { calls.push({ table, op, values }); const r = tables[table] ?? { data: null }; return { data: r.data, error: r.error ?? null }; };
  const thenable = (fn: () => unknown) => { const p = Promise.resolve(fn()) as Promise<unknown> & { overrideTypes?: () => unknown }; p.overrideTypes = () => p; return p; };
  q.maybeSingle = () => thenable(resolve);
  q.single = () => thenable(resolve);
  q.overrideTypes = () => q;
  q.then = (res: (v: unknown) => unknown) => res(resolve());
  return q;
}
const supabase = { from: (t: string) => chain(t) };

vi.mock("server-only", () => ({}));
const requirePracticeContext = vi.fn();
vi.mock("@/lib/api/auth", () => ({ requirePracticeContext: (...a: unknown[]) => requirePracticeContext(...a) }));

import { GET as listAppts, POST as book } from "@/app/api/appointments/route";
import { GET as getAppt, PATCH as patchAppt } from "@/app/api/appointments/[id]/route";
import { GET as listPractitioners, POST as addPractitioner } from "@/app/api/practitioners/route";
import { PATCH as patchPractitioner } from "@/app/api/practitioners/[id]/route";
import { GET as listRequests } from "@/app/api/appointment-requests/route";
import { PATCH as patchRequest } from "@/app/api/appointment-requests/[id]/route";

const body = (m: string, b: unknown) => new Request("http://x/api", { method: m, body: JSON.stringify(b), headers: { "Content-Type": "application/json" } });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const P = (id: string) => ({ params: Promise.resolve({ id }) }) as any;
const start = "2026-12-08T10:00:00.000Z"; const end = "2026-12-08T10:30:00.000Z";
const valid = { patientId: PATIENT, locationId: LOC, practitionerId: PRAC, appointmentType: "check_up", startsAt: start, endsAt: end, notes: null, requestId: null };
const row = { id: APPT, patient_id: PATIENT, location_id: LOC, practitioner_id: PRAC, appointment_type: "check_up", starts_at: start, ends_at: end, status: "scheduled", source: "staff", notes: null, cancel_reason: null, patients: { name: "Pat Synthetic" } };
const code = async (r: Response) => (await r.json()).error?.code;

beforeEach(() => {
  role = "receptionist"; signedIn = true; tables = {}; calls.length = 0; filters.length = 0;
  requirePracticeContext.mockReset();
  requirePracticeContext.mockImplementation(async (opts?: { permission?: Permission | Permission[] }) => {
    if (!signedIn) throw new ApiError(401, "unauthorized", "Authentication required");
    const needed = opts?.permission === undefined ? [] : [opts.permission].flat();
    if (needed.some((p) => !roleHasPermission(role, p))) throw new ApiError(403, "forbidden", "no");
    return { supabase, practiceId: PRACTICE, role, user: { id: "u" } };
  });
});

describe("authentication and permissions", () => {
  it("signed-out callers get 401 everywhere", async () => {
    signedIn = false;
    const res = [
      await listAppts(new Request("http://x/api/appointments?from=2026-12-01T00:00:00Z&to=2026-12-08T00:00:00Z")), await book(body("POST", valid)),
      await getAppt(new Request("http://x"), P(APPT)), await patchAppt(body("PATCH", { status: "cancelled" }), P(APPT)),
      await listPractitioners(), await addPractitioner(body("POST", { displayName: "A" })), await patchPractitioner(body("PATCH", { isActive: false }), P(PRAC)),
      await listRequests(), await patchRequest(body("PATCH", { status: "DECLINED" }), P(APPT)),
    ];
    for (const r of res) expect(r.status).toBe(401);
  });

  it("dentists and admin staff can view but not book; only managers add practitioners", async () => {
    for (const r of ["dentist", "admin_staff"] as Role[]) {
      role = r;
      expect((await book(body("POST", valid))).status).toBe(403);
      expect((await patchAppt(body("PATCH", { status: "cancelled" }), P(APPT))).status).toBe(403);
      expect((await patchRequest(body("PATCH", { status: "DECLINED" }), P(APPT))).status).toBe(403);
      expect((await listPractitioners()).status).toBe(200);
    }
    role = "receptionist";
    expect((await addPractitioner(body("POST", { displayName: "Dr A" }))).status).toBe(403);
    expect((await patchPractitioner(body("PATCH", { isActive: false }), P(PRAC))).status).toBe(403);
    role = "practice_manager";
    tables.practitioners = { data: { id: PRAC, user_id: null, display_name: "Dr A", kind: "dentist", colour: "#2563eb", is_active: true } };
    expect((await addPractitioner(body("POST", { displayName: "Dr A" }))).status).toBe(201);
    expect(calls.some((c) => c.table === "appointments")).toBe(false);
  });
});

describe("booking", () => {
  it("books for the SESSION's practice and returns the appointment", async () => {
    tables.appointments = { data: { ...row } };
    const res = await book(body("POST", { ...valid, practice_id: "other" }));
    expect(res.status).toBe(422);                       // unknown fields are refused, never trusted
    const ok = await book(body("POST", valid));
    expect(ok.status).toBe(201);
    const insert = calls.find((c) => c.op === "insert")?.values as Record<string, unknown>;
    expect(insert).toMatchObject({ practice_id: PRACTICE, patient_id: PATIENT, location_id: LOC, practitioner_id: PRAC });
    expect((await ok.json()).data.patientName).toBe("Pat Synthetic");
  });

  it.each([
    ["end before start", { endsAt: "2026-12-08T09:00:00.000Z" }],
    ["not a date", { startsAt: "tomorrow" }],
    ["bad type", { appointmentType: "surgery" }],
    ["long notes", { notes: "x".repeat(501) }],
    ["missing patient", { patientId: "nope" }],
  ])("rejects %s", async (_l, over) => {
    expect((await book(body("POST", { ...valid, ...over }))).status).toBe(422);
    expect(calls).toHaveLength(0);
  });

  it("maps database refusals: double booking 409, foreign links 422, location access 403", async () => {
    tables.appointments = { data: null, error: { code: "23P01", message: "overlap" } };
    let res = await book(body("POST", valid)); expect(res.status).toBe(409); expect(await code(res)).toBe("double_booked");
    tables.appointments = { data: null, error: { code: "23514", message: "x" } };
    expect((await book(body("POST", valid))).status).toBe(422);
    tables.appointments = { data: null, error: { code: "23503", message: "x" } };
    expect((await book(body("POST", valid))).status).toBe(422);
    tables.appointments = { data: null, error: { code: "42501", message: "rls" } };
    res = await book(body("POST", valid)); expect(res.status).toBe(403);
  });
});

describe("updating", () => {
  it("only sends the fields that were provided, always scoped to the session's practice", async () => {
    tables.appointments = { data: { ...row, status: "cancelled" } };
    const res = await patchAppt(body("PATCH", { status: "cancelled", cancelReason: "Patient called" }), P(APPT));
    expect(res.status).toBe(200);
    expect(calls.find((c) => c.op === "update")?.values).toEqual({ status: "cancelled", cancel_reason: "Patient called" });
    expect(filters).toContainEqual(["appointments", "practice_id", PRACTICE]);
  });
  it("refuses empty, unknown, bad-status and backwards updates; 404 when not found; 409 on a clash", async () => {
    expect((await patchAppt(body("PATCH", {}), P(APPT))).status).toBe(422);
    expect((await patchAppt(body("PATCH", { patientId: PATIENT }), P(APPT))).status).toBe(422);   // a patient can never be changed
    expect((await patchAppt(body("PATCH", { status: "deleted" }), P(APPT))).status).toBe(422);
    expect((await patchAppt(body("PATCH", { startsAt: end, endsAt: start }), P(APPT))).status).toBe(422);
    expect((await patchAppt(body("PATCH", { status: "confirmed" }), P("not-a-uuid"))).status).toBeGreaterThanOrEqual(400);
    tables.appointments = { data: null };
    expect((await patchAppt(body("PATCH", { status: "confirmed" }), P(APPT))).status).toBe(404);
    tables.appointments = { data: null, error: { code: "23P01", message: "overlap" } };
    expect((await patchAppt(body("PATCH", { startsAt: start, endsAt: end }), P(APPT))).status).toBe(409);
  });
});

describe("calendar query", () => {
  it("requires a bounded date range", async () => {
    tables.appointments = { data: [row] };
    expect((await listAppts(new Request("http://x/api/appointments"))).status).toBe(422);
    expect((await listAppts(new Request("http://x/api/appointments?from=2026-01-01T00:00:00Z&to=2026-12-31T00:00:00Z"))).status).toBe(422);
    const ok = await listAppts(new Request("http://x/api/appointments?from=2026-12-01T00:00:00Z&to=2026-12-08T00:00:00Z"));
    expect(ok.status).toBe(200);
    expect((await ok.json()).data).toHaveLength(1);
    expect(filters).toContainEqual(["appointments", "practice_id", PRACTICE]);
  });
});

describe("booking requests", () => {
  it("staff can contact or decline, but never confirm directly", async () => {
    tables.appointment_requests = { data: { id: APPT } };
    expect((await patchRequest(body("PATCH", { status: "CONTACTED" }), P(APPT))).status).toBe(200);
    expect((await patchRequest(body("PATCH", { status: "CONFIRMED" }), P(APPT))).status).toBe(422);
    tables.appointment_requests = { data: null };
    expect((await patchRequest(body("PATCH", { status: "DECLINED" }), P(APPT))).status).toBe(404);
  });
  it("lists open requests", async () => {
    tables.appointment_requests = { data: [{ id: APPT, patient_id: PATIENT, customer_name: "Pat", service_name: "Check-up", preferred_date: "2026-12-10", preferred_time: "morning", notes: null, status: "PENDING", created_at: start }] };
    const res = await listRequests();
    expect((await res.json()).data[0]).toMatchObject({ patientName: "Pat", service: "Check-up", status: "PENDING" });
  });
});
