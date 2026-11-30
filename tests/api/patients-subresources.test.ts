import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "@/lib/api/errors";
import { PERMISSIONS, ROLE_PERMISSIONS, type Permission, type Role } from "@/lib/auth/permissions";

// ---- fakes -------------------------------------------------------------------------------------
interface Rec { table: string; op: "select" | "insert" | "update" | "delete" | "upsert"; values?: unknown; filters: Record<string, unknown>; opts?: unknown }
const recs: Rec[] = [];
type Resp = { data: unknown; error: null | { code?: string; message: string } };
let respond: (r: Rec) => Resp = () => ({ data: { id: "x" }, error: null });
const rpc = vi.fn();

function chain(table: string) {
  const rec: Rec = { table, op: "select", filters: {} };
  recs.push(rec);
  const q: Record<string, unknown> = {};
  q.select = () => q;
  q.insert = (v: unknown) => { rec.op = "insert"; rec.values = v; return q; };
  q.update = (v: unknown) => { rec.op = "update"; rec.values = v; return q; };
  q.upsert = (v: unknown, o: unknown) => { rec.op = "upsert"; rec.values = v; rec.opts = o; return q; };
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

import { POST as addContact } from "@/app/api/patients/[id]/contacts/route";
import { PATCH as patchContact, DELETE as deleteContact } from "@/app/api/patients/[id]/contacts/[contactId]/route";
import { PUT as putPreferences } from "@/app/api/patients/[id]/preferences/route";
import { GET as getConsent, POST as postConsent } from "@/app/api/patients/[id]/consent/route";
import { POST as addLead } from "@/app/api/patients/[id]/leads/route";
import { GET as exportPatient } from "@/app/api/patients/[id]/export/route";
import { POST as erasePatient } from "@/app/api/patients/[id]/erase/route";

const ID = "3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b";
const CID = "9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c5d";
const json = (body: unknown, method = "POST") => new Request("http://x/api", { method, body: JSON.stringify(body) });
const get = () => new Request("http://x/api", { method: "GET" });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) }) as never;
const ctx2 = (id: string, contactId: string) => ({ params: Promise.resolve({ id, contactId }) }) as never;
const without = (p: Permission) => { grants = new Set(PERMISSIONS.filter((x) => x !== p)); };
const asRole = (r: Role) => { grants = new Set(ROLE_PERMISSIONS[r]); };
const patientExists = (r: Rec) => (r.table === "patients" ? { data: { id: ID }, error: null } : null);

beforeEach(() => {
  recs.length = 0; signedOut = false; grants = new Set(PERMISSIONS);
  respond = (r) => patientExists(r) ?? { data: { id: "new-id" }, error: null };
  rpc.mockReset(); rpc.mockResolvedValue({ data: null, error: null });
  requirePracticeContext.mockReset();
  requirePracticeContext.mockImplementation(async (opts?: { permission?: Permission | Permission[] }) => {
    if (signedOut) throw new ApiError(401, "unauthorized", "Authentication required");
    for (const p of [opts?.permission ?? []].flat()) if (!grants.has(p)) throw new ApiError(403, "forbidden", "Your role cannot perform this action");
    return session;
  });
});

describe("POST /api/patients/[id]/contacts", () => {
  it("requires sign-in and patients.edit", async () => {
    signedOut = true;
    expect((await addContact(json({ kind: "email", value: "a@b.co" }), ctx(ID))).status).toBe(401);
    signedOut = false; without("patients.edit");
    expect((await addContact(json({ kind: "email", value: "a@b.co" }), ctx(ID))).status).toBe(403);
    expect(recs).toHaveLength(0);
  });

  it("validates by kind with the field path", async () => {
    for (const body of [{ kind: "mobile", value: "12" }, { kind: "email", value: "nope" }, { kind: "fax", value: "x" }, {}]) {
      expect((await addContact(json(body), ctx(ID))).status, JSON.stringify(body)).toBe(422);
    }
    const res = await addContact(json({ kind: "mobile", value: "12" }), ctx(ID));
    expect((await res.json()).error.details[0].path).toBe("value");
  });

  it("answers 404 for a malformed id or a patient outside the practice", async () => {
    expect((await addContact(json({ kind: "email", value: "a@b.co" }), ctx("nope"))).status).toBe(404);
    respond = () => ({ data: null, error: null });
    expect((await addContact(json({ kind: "email", value: "a@b.co" }), ctx(ID))).status).toBe(404);
    expect(recs.every((r) => r.op === "select")).toBe(true);
  });

  it("inserts with the practice from the session (never the body) and returns the contact", async () => {
    respond = (r) => (r.op === "insert" ? { data: { id: CID, kind: "mobile", value: "+447912345678", is_primary: true, label: null, source: "manual" }, error: null } : patientExists(r)!);
    const res = await addContact(json({ kind: "mobile", value: "07912 345678", isPrimary: true, practice_id: "evil", patient_id: "evil", source: "csv_import" }), ctx(ID));
    expect(res.status).toBe(201);
    expect((await res.json()).data).toEqual({ id: CID, kind: "mobile", value: "+447912345678", isPrimary: true, label: null, source: "manual" });
    const insert = recs.find((r) => r.op === "insert")!;
    expect(insert.table).toBe("patient_contacts");
    expect(insert.values).toEqual({ practice_id: "practice-1", patient_id: ID, kind: "mobile", value: "+447912345678", is_primary: true, label: null });
  });

  it("maps duplicates to 409 and database validation to 422; other errors are hidden", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const failWith = (code: string) => { respond = (r) => (r.op === "insert" ? { data: null, error: { code, message: "secret internals" } } : patientExists(r)!); };
    failWith("23505");
    expect((await addContact(json({ kind: "email", value: "a@b.co" }), ctx(ID))).status).toBe(409);
    failWith("23514");
    expect((await addContact(json({ kind: "email", value: "a@b.co" }), ctx(ID))).status).toBe(422);
    failWith("XX000");
    const res = await addContact(json({ kind: "email", value: "a@b.co" }), ctx(ID));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("secret internals");
  });
});

describe("PATCH and DELETE /api/patients/[id]/contacts/[contactId]", () => {
  it("require patients.edit and valid ids", async () => {
    without("patients.edit");
    expect((await patchContact(json({ label: "Work" }, "PATCH"), ctx2(ID, CID))).status).toBe(403);
    expect((await deleteContact(get(), ctx2(ID, CID))).status).toBe(403);
    grants = new Set(PERMISSIONS);
    expect((await patchContact(json({ label: "Work" }, "PATCH"), ctx2("nope", CID))).status).toBe(404);
    expect((await deleteContact(get(), ctx2(ID, "nope"))).status).toBe(404);
  });

  it("PATCH validates, scopes to patient and practice, and maps columns", async () => {
    expect((await patchContact(json({}, "PATCH"), ctx2(ID, CID))).status).toBe(422);
    respond = () => ({ data: { id: CID }, error: null });
    const res = await patchContact(json({ isPrimary: true, label: "Work", practice_id: "evil" }, "PATCH"), ctx2(ID, CID));
    expect(res.status).toBe(200);
    const u = recs.find((r) => r.op === "update")!;
    expect(u.values).toEqual({ is_primary: true, label: "Work" });
    expect(u.filters).toEqual({ id: CID, patient_id: ID, practice_id: "practice-1" });
  });

  it("PATCH answers 404 when nothing matched, 409 on a clash and 422 on an invalid value", async () => {
    respond = () => ({ data: null, error: null });
    expect((await patchContact(json({ label: "x" }, "PATCH"), ctx2(ID, CID))).status).toBe(404);
    respond = () => ({ data: null, error: { code: "23505", message: "dup" } });
    expect((await patchContact(json({ isPrimary: true }, "PATCH"), ctx2(ID, CID))).status).toBe(409);
    respond = () => ({ data: null, error: { code: "23514", message: "bad" } });
    expect((await patchContact(json({ value: "nonsense" }, "PATCH"), ctx2(ID, CID))).status).toBe(422);
  });

  it("DELETE removes only this patient's contact in this practice, 404 otherwise", async () => {
    respond = () => ({ data: [{ id: CID }], error: null });
    expect((await deleteContact(get(), ctx2(ID, CID))).status).toBe(200);
    expect(recs.find((r) => r.op === "delete")!.filters).toEqual({ id: CID, patient_id: ID, practice_id: "practice-1" });
    respond = () => ({ data: [], error: null });
    expect((await deleteContact(get(), ctx2(ID, CID))).status).toBe(404);
  });
});

describe("PUT /api/patients/[id]/preferences", () => {
  it("requires sign-in and patients.edit", async () => {
    signedOut = true;
    expect((await putPreferences(json({ preferredLanguage: "Welsh" }, "PUT"), ctx(ID))).status).toBe(401);
    signedOut = false; without("patients.edit");
    expect((await putPreferences(json({ preferredLanguage: "Welsh" }, "PUT"), ctx(ID))).status).toBe(403);
  });

  it("validates the body", async () => {
    expect((await putPreferences(json({}, "PUT"), ctx(ID))).status).toBe(422);
    expect((await putPreferences(json({ preferredChannel: "carrier-pigeon" }, "PUT"), ctx(ID))).status).toBe(422);
    expect((await putPreferences(json({ preferredLocationId: "nope" }, "PUT"), ctx(ID))).status).toBe(422);
    expect((await putPreferences(json({ contactNotes: "x".repeat(501) }, "PUT"), ctx(ID))).status).toBe(422);
  });

  it("upserts keyed on the patient, with only the provided fields and the practice from the session", async () => {
    const res = await putPreferences(json({ preferredChannel: "email", contactNotes: "", practice_id: "evil" }, "PUT"), ctx(ID));
    expect(res.status).toBe(200);
    const u = recs.find((r) => r.op === "upsert")!;
    expect(u.table).toBe("patient_preferences");
    expect(u.values).toEqual({ practice_id: "practice-1", patient_id: ID, preferred_channel: "email", contact_notes: null });
    expect(u.opts).toEqual({ onConflict: "patient_id" });
  });

  it("answers 404 for a missing patient and 422 for a location from another practice", async () => {
    respond = () => ({ data: null, error: null });
    expect((await putPreferences(json({ preferredChannel: "email" }, "PUT"), ctx(ID))).status).toBe(404);
    respond = (r) => (r.op === "upsert" ? { data: null, error: { code: "23503", message: "fk" } } : patientExists(r)!);
    expect((await putPreferences(json({ preferredLocationId: CID }, "PUT"), ctx(ID))).status).toBe(422);
  });
});

describe("consent", () => {
  const grant = { purpose: "reminders", channel: "whatsapp", status: "granted", source: "patient_message", evidence: "Replied YES to reminders on WhatsApp" };

  it("GET requires patients.view, 404s for a missing patient and maps the overview", async () => {
    without("patients.view");
    expect((await getConsent(get(), ctx(ID))).status).toBe(403);
    grants = new Set(PERMISSIONS);
    rpc.mockResolvedValue({ data: [{ purpose: "marketing", channel: "email", status: "withdrawn", source: "stop_keyword", recorded_at: "2026-12-01T10:00:00Z" }], error: null });
    const res = await getConsent(get(), ctx(ID));
    expect((await res.json()).data).toEqual([{ purpose: "marketing", channel: "email", status: "withdrawn", source: "stop_keyword", recordedAt: "2026-12-01T10:00:00Z" }]);
    expect(rpc).toHaveBeenCalledWith("patient_consent_overview", { p_patient_id: ID });
    respond = () => ({ data: null, error: null });
    expect((await getConsent(get(), ctx(ID))).status).toBe(404);
  });

  it("POST requires sign-in and patients.edit", async () => {
    signedOut = true;
    expect((await postConsent(json(grant), ctx(ID))).status).toBe(401);
    signedOut = false; without("patients.edit");
    expect((await postConsent(json(grant), ctx(ID))).status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("POST rejects a grant without evidence, a grant recorded as staff_recorded, automatic-only sources and mismatched channels", async () => {
    expect((await postConsent(json({ ...grant, evidence: "" }), ctx(ID))).status).toBe(422);
    expect((await postConsent(json({ ...grant, source: "staff_recorded" }), ctx(ID))).status).toBe(422);
    expect((await postConsent(json({ ...grant, source: "stop_keyword" }), ctx(ID))).status).toBe(422);
    expect((await postConsent(json({ ...grant, source: "csv_import" }), ctx(ID))).status).toBe(422);
    expect((await postConsent(json({ ...grant, purpose: "all_messages" }), ctx(ID))).status).toBe(422);
    expect((await postConsent(json({ ...grant, channel: "all" }), ctx(ID))).status).toBe(422);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("POST records through the ledger function with the caller's practice scoped by the patient", async () => {
    rpc.mockResolvedValue({ data: "consent-1", error: null });
    const res = await postConsent(json({ ...grant, practice_id: "evil", recorded_by: "evil" }), ctx(ID));
    expect(res.status).toBe(201);
    expect((await res.json()).data).toEqual({ consentId: "consent-1" });
    expect(rpc).toHaveBeenCalledWith("record_consent", {
      p_patient_id: ID, p_purpose: "reminders", p_channel: "whatsapp", p_status: "granted", p_source: "patient_message", p_evidence: "Replied YES to reminders on WhatsApp",
    });
  });

  it("POST allows a withdrawal without evidence and maps database errors", async () => {
    await postConsent(json({ purpose: "all_messages", channel: "all", status: "withdrawn", source: "staff_recorded" }), ctx(ID));
    expect(rpc.mock.calls[0][1]).toMatchObject({ p_status: "withdrawn", p_evidence: null });
    rpc.mockResolvedValue({ data: null, error: { code: "23514", message: "consent_grant_needs_evidence" } });
    expect((await postConsent(json(grant), ctx(ID))).status).toBe(422);
    rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "no" } });
    expect((await postConsent(json(grant), ctx(ID))).status).toBe(403);
    respond = () => ({ data: null, error: null });
    expect((await postConsent(json(grant), ctx(ID))).status).toBe(404);
  });
});

describe("POST /api/patients/[id]/leads", () => {
  it("requires patients.edit, validates and 404s for a missing patient", async () => {
    without("patients.edit");
    expect((await addLead(json({ interest: "Check-up" }), ctx(ID))).status).toBe(403);
    grants = new Set(PERMISSIONS);
    expect((await addLead(json({ source: "smoke-signal" }), ctx(ID))).status).toBe(422);
    expect((await addLead(json({ assignedTo: "nope" }), ctx(ID))).status).toBe(422);
    respond = () => ({ data: null, error: null });
    expect((await addLead(json({ interest: "Check-up" }), ctx(ID))).status).toBe(404);
  });

  it("inserts with practice from the session; created_by and status are not accepted from the body", async () => {
    const res = await addLead(json({ interest: "Check-up", source: "phone", assignedTo: CID, created_by: "evil", status: "booked", practice_id: "evil" }), ctx(ID));
    expect(res.status).toBe(201);
    expect((await res.json()).data).toEqual({ leadId: "new-id" });
    expect(recs.find((r) => r.op === "insert")!.values).toEqual({
      practice_id: "practice-1", patient_id: ID, interest: "Check-up", source: "phone", location_id: null, assigned_to: CID,
    });
  });

  it("maps an invalid assignee to 422", async () => {
    respond = (r) => (r.op === "insert" ? { data: null, error: { code: "23514", message: "no access" } } : patientExists(r)!);
    expect((await addLead(json({ assignedTo: CID }), ctx(ID))).status).toBe(422);
  });
});

describe("GET /api/patients/[id]/export", () => {
  it("is limited to patients.export (managers and owners), not receptionists, dentists or administrative staff", async () => {
    for (const role of ["receptionist", "dentist", "admin_staff"] as const) {
      asRole(role);
      expect((await exportPatient(get(), ctx(ID))).status, role).toBe(403);
    }
    expect(rpc).not.toHaveBeenCalled();
    asRole("practice_manager");
    rpc.mockResolvedValue({ data: { patient: { id: ID } }, error: null });
    expect((await exportPatient(get(), ctx(ID))).status).toBe(200);
  });

  it("returns the data as a no-store JSON attachment", async () => {
    rpc.mockResolvedValue({ data: { patient: { id: ID } }, error: null });
    const res = await exportPatient(get(), ctx(ID));
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Disposition")).toBe(`attachment; filename="patient-${ID}.json"`);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({ data: { patient: { id: ID } } });
    expect(rpc).toHaveBeenCalledWith("export_patient_data", { p_patient_id: ID });
  });

  it("answers 401, 404 and maps a database refusal to 403", async () => {
    signedOut = true;
    expect((await exportPatient(get(), ctx(ID))).status).toBe(401);
    signedOut = false;
    expect((await exportPatient(get(), ctx("nope"))).status).toBe(404);
    rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "no permission" } });
    expect((await exportPatient(get(), ctx(ID))).status).toBe(403);
    respond = () => ({ data: null, error: null });
    expect((await exportPatient(get(), ctx(ID))).status).toBe(404);
  });
});

describe("POST /api/patients/[id]/erase", () => {
  const body = { reason: "patient_request", confirm: true };

  it("is limited to patients.delete (managers and owners)", async () => {
    for (const role of ["receptionist", "dentist", "admin_staff"] as const) {
      asRole(role);
      expect((await erasePatient(json(body), ctx(ID))).status, role).toBe(403);
    }
    expect(rpc).not.toHaveBeenCalled();
    signedOut = true;
    expect((await erasePatient(json(body), ctx(ID))).status).toBe(401);
  });

  it("requires explicit confirmation and a valid reason", async () => {
    expect((await erasePatient(json({ reason: "patient_request" }), ctx(ID))).status).toBe(422);
    expect((await erasePatient(json({ reason: "patient_request", confirm: false }), ctx(ID))).status).toBe(422);
    expect((await erasePatient(json({ reason: "because", confirm: true }), ctx(ID))).status).toBe(422);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("erases through the database function and nothing else", async () => {
    const res = await erasePatient(json({ ...body, practice_id: "evil" }), ctx(ID));
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({ erased: true });
    expect(rpc).toHaveBeenCalledWith("erase_patient", { p_patient_id: ID, p_reason: "patient_request" });
  });

  it("answers 404 for a malformed id or a patient outside the practice, and maps refusals", async () => {
    expect((await erasePatient(json(body), ctx("nope"))).status).toBe(404);
    respond = () => ({ data: null, error: null });
    expect((await erasePatient(json(body), ctx(ID))).status).toBe(404);
    expect(rpc).not.toHaveBeenCalled();
    respond = (r) => patientExists(r)!;
    rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "no" } });
    expect((await erasePatient(json(body), ctx(ID))).status).toBe(403);
    rpc.mockResolvedValue({ data: null, error: { code: "22023", message: "bad reason" } });
    expect((await erasePatient(json(body), ctx(ID))).status).toBe(422);
  });
});
