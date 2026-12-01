import { beforeEach, describe, expect, it, vi } from "vitest";
import { roleHasPermission, type Permission, type Role } from "@/lib/auth/permissions";
import { ApiError } from "@/lib/api/errors";

/**
 * Document routes with a scripted Supabase fake: permissions, the two-step upload, the audited
 * download link, and the practice always coming from the session.
 */
const PRACTICE = "11111111-1111-4111-8111-111111111111";
const PATIENT = "22222222-2222-4222-8222-222222222222";
const DOC = "33333333-3333-4333-8333-333333333333";
let role: Role = "receptionist";
let signedIn = true;
let tables: Record<string, { data: unknown; error?: { code?: string; message: string } | null }> = {};
let rpcs: Record<string, { data: unknown; error?: { code?: string; message: string } | null }> = {};
const calls: { table: string; op: string; values?: unknown }[] = [];
const rpcCalls: { name: string; args: unknown }[] = [];

function chain(table: string) {
  let op = "select"; let values: unknown;
  const q: Record<string, unknown> = {};
  for (const m of ["select", "eq", "is", "in", "not", "order", "range", "limit", "lt"]) q[m] = () => q;
  q.insert = (v: unknown) => { op = "insert"; values = v; return q; };
  q.update = (v: unknown) => { op = "update"; values = v; return q; };
  q.delete = () => { op = "delete"; return q; };
  const resolve = () => { calls.push({ table, op, values }); const r = tables[table] ?? { data: null }; return { data: r.data, error: r.error ?? null }; };
  const thenable = () => { const p = Promise.resolve(resolve()) as Promise<unknown> & { overrideTypes?: () => unknown }; p.overrideTypes = () => p; return p; };
  q.maybeSingle = thenable; q.single = thenable;
  q.overrideTypes = () => q;
  q.then = (res: (v: unknown) => unknown) => res(resolve());
  return q;
}
const supabase = {
  from: (t: string) => chain(t),
  rpc: async (name: string, args: unknown) => { rpcCalls.push({ name, args }); const r = rpcs[name] ?? { data: null }; return { data: r.data, error: r.error ?? null }; },
};

vi.mock("server-only", () => ({}));
const requirePracticeContext = vi.fn();
vi.mock("@/lib/api/auth", () => ({ requirePracticeContext: (...a: unknown[]) => requirePracticeContext(...a) }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => ({}) }));

const createUploadUrl = vi.fn(async () => ({ url: "https://mock.storage.invalid/upload/x", token: "tok" }));
const createDownloadUrl = vi.fn(async () => ({ url: "https://mock.storage.invalid/download/x" }));
const statObject = vi.fn(async () => ({ size: 2048, mimeType: "application/pdf" }) as { size: number; mimeType: string | null } | null);
vi.mock("@/lib/storage/client", async (orig) => ({
  ...(await orig<typeof import("@/lib/storage/client")>()),
  getStorageProvider: () => ({ mode: "mock", createUploadUrl, createDownloadUrl, statObject, remove: vi.fn() }),
}));

import { GET as listDocs } from "@/app/api/documents/route";
import { POST as uploadUrl } from "@/app/api/documents/upload-url/route";
import { POST as confirm } from "@/app/api/documents/[id]/confirm/route";
import { GET as download } from "@/app/api/documents/[id]/download/route";
import { GET as getDoc, PATCH as patchDoc, DELETE as deleteDoc } from "@/app/api/documents/[id]/route";

const body = (m: string, b: unknown) => new Request("http://x/api", { method: m, body: JSON.stringify(b), headers: { "Content-Type": "application/json" } });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const P = (id: string) => ({ params: Promise.resolve({ id }) }) as any;
const code = async (r: Response) => (await r.json()).error?.code;
const valid = { patientId: PATIENT, category: "consent_form", title: "Consent form", fileName: "consent.pdf", mimeType: "application/pdf", sizeBytes: 2048 };
const docRow = {
  id: DOC, patient_id: PATIENT, category: "consent_form", is_clinical: false, title: "Consent form", file_name: "consent.pdf",
  mime_type: "application/pdf", size_bytes: 2048, status: "ready", source: "upload", uploaded_by: null, created_at: "2026-12-01T10:00:00Z", patients: { name: "Pat" },
};

beforeEach(() => {
  role = "receptionist"; signedIn = true; tables = {}; rpcs = {}; calls.length = 0; rpcCalls.length = 0;
  createUploadUrl.mockClear(); createDownloadUrl.mockClear(); statObject.mockClear();
  statObject.mockResolvedValue({ size: 2048, mimeType: "application/pdf" });
  requirePracticeContext.mockReset();
  requirePracticeContext.mockImplementation(async (opts?: { permission?: Permission | Permission[] }) => {
    if (!signedIn) throw new ApiError(401, "unauthorized", "Authentication required");
    const needed = opts?.permission === undefined ? [] : [opts.permission].flat();
    if (needed.some((p) => !roleHasPermission(role, p))) throw new ApiError(403, "forbidden", "no");
    return { supabase, practiceId: PRACTICE, role, user: { id: "u" } };
  });
});

describe("authentication and permissions", () => {
  it("signed-out callers get 401 on every route", async () => {
    signedIn = false;
    const res = [
      await listDocs(new Request("http://x/api/documents")), await uploadUrl(body("POST", valid)),
      await confirm(new Request("http://x"), P(DOC)), await download(new Request("http://x"), P(DOC)),
      await getDoc(new Request("http://x"), P(DOC)), await patchDoc(body("PATCH", { title: "x" }), P(DOC)),
      await deleteDoc(body("DELETE", { reason: null }), P(DOC)),
    ];
    for (const r of res) expect(r.status).toBe(401);
  });

  it("the permission each route asks for matches the matrix", async () => {
    tables.documents = { data: [docRow] };
    await listDocs(new Request("http://x/api/documents"));
    await uploadUrl(body("POST", valid));
    await download(new Request("http://x"), P(DOC));
    await patchDoc(body("PATCH", { title: "x" }), P(DOC));
    const asked = requirePracticeContext.mock.calls.map((c) => (c[0] as { permission: string }).permission);
    expect(asked).toEqual(["documents.view", "documents.upload", "documents.view", "documents.upload"]);
  });

  it("someone without documents.clinical cannot file a clinical document, and nothing is written", async () => {
    tables.documents = { data: { id: DOC } };
    for (const category of ["radiograph", "clinical_photo", "treatment_plan", "medical_history", "referral", "clinical_other"]) {
      const res = await uploadUrl(body("POST", { ...valid, category }));
      expect(res.status).toBe(403);
    }
    expect(calls).toHaveLength(0);
    expect(createUploadUrl).not.toHaveBeenCalled();
    role = "dentist";
    expect((await uploadUrl(body("POST", { ...valid, category: "radiograph" }))).status).toBe(201);
  });
});

describe("asking for an upload link", () => {
  it("writes the row for the SESSION's practice first, then asks storage for one short-lived link", async () => {
    tables.documents = { data: { id: DOC } };
    const res = await uploadUrl(body("POST", valid));
    expect(res.status).toBe(201);
    const insert = calls.find((c) => c.op === "insert")?.values as Record<string, unknown>;
    expect(insert).toMatchObject({ practice_id: PRACTICE, patient_id: PATIENT, status: "pending", source: "upload", mime_type: "application/pdf" });
    expect(String(insert.storage_path).startsWith(`${PRACTICE}/`)).toBe(true);
    const json = (await res.json()).data;
    expect(json).toMatchObject({ documentId: DOC, uploadUrl: "https://mock.storage.invalid/upload/x" });
    expect(json.expiresInSeconds).toBeLessThanOrEqual(300);
  });

  it("ignores a practice id in the request and cleans the file name", async () => {
    tables.documents = { data: { id: DOC } };
    expect((await uploadUrl(body("POST", { ...valid, practiceId: "someone-else" }))).status).toBe(422);
    await uploadUrl(body("POST", { ...valid, fileName: "../../etc/passwd" }));
    expect((calls.find((c) => c.op === "insert")?.values as Record<string, unknown>).file_name).toBe("passwd");
    expect(JSON.stringify(calls)).not.toContain("someone-else");
  });

  it.each([
    ["an executable", { mimeType: "application/x-msdownload" }],
    ["an empty title", { title: "  " }],
    ["a file over 25 MB", { sizeBytes: 26214401 }],
    ["an empty file", { sizeBytes: 0 }],
    ["no patient and a patient category", { patientId: null }],
  ])("refuses %s", async (_label, over) => {
    expect((await uploadUrl(body("POST", { ...valid, ...over }))).status).toBe(422);
    expect(calls).toHaveLength(0);
  });

  it("allows a practice-wide document with no patient", async () => {
    tables.documents = { data: { id: DOC } };
    expect((await uploadUrl(body("POST", { ...valid, patientId: null, category: "practice_document" }))).status).toBe(201);
  });

  it("maps a foreign patient to a clear refusal", async () => {
    tables.documents = { data: null, error: { code: "23503", message: "fk" } };
    expect((await uploadUrl(body("POST", valid))).status).toBe(422);
  });
});

describe("confirming an upload", () => {
  it("asks storage what really arrived and records the stored size, not the browser's", async () => {
    tables.documents = { data: { ...docRow, storage_path: "p/x.pdf", status: "pending" } };
    statObject.mockResolvedValue({ size: 4096, mimeType: "application/pdf" });
    const res = await confirm(new Request("http://x"), P(DOC));
    expect(res.status).toBe(200);
    expect(calls.find((c) => c.op === "update")?.values).toEqual({ status: "ready", size_bytes: 4096 });
  });

  it("refuses when the file never arrived, and is safe to call twice", async () => {
    tables.documents = { data: { id: DOC, storage_path: "p/x.pdf", status: "pending" } };
    statObject.mockResolvedValue(null);
    const res = await confirm(new Request("http://x"), P(DOC));
    expect(res.status).toBe(422);
    expect(await code(res)).toBe("upload_incomplete");
    expect(calls.some((c) => c.op === "update")).toBe(false);

    tables.documents = { data: { ...docRow, storage_path: "p/x.pdf", status: "ready" } };
    expect((await confirm(new Request("http://x"), P(DOC))).status).toBe(200);
    expect(calls.some((c) => c.op === "update")).toBe(false);
  });

  it("404s for a document of another practice", async () => {
    tables.documents = { data: null };
    expect((await confirm(new Request("http://x"), P(DOC))).status).toBe(404);
  });
});

describe("downloading", () => {
  it("records the access before making a link, and the link is short-lived", async () => {
    tables.documents = { data: { ...docRow, storage_path: "p/x.pdf" } };
    const res = await download(new Request("http://x"), P(DOC));
    expect(res.status).toBe(200);
    expect(rpcCalls).toContainEqual({ name: "log_document_access", args: { p_document_id: DOC } });
    const json = (await res.json()).data;
    expect(json.url).toBe("https://mock.storage.invalid/download/x");
    expect(json.expiresInSeconds).toBeLessThanOrEqual(300);
  });

  it("makes no link when the audit entry is refused, when the file is still uploading, or when it is not ours", async () => {
    tables.documents = { data: { ...docRow, storage_path: "p/x.pdf" } };
    rpcs.log_document_access = { data: null, error: { code: "P0002", message: "not found" } };
    expect((await download(new Request("http://x"), P(DOC))).status).toBe(404);
    expect(createDownloadUrl).not.toHaveBeenCalled();

    rpcs = {};
    tables.documents = { data: { ...docRow, status: "pending", storage_path: "p/x.pdf" } };
    expect((await download(new Request("http://x"), P(DOC))).status).toBe(404);
    tables.documents = { data: null };
    expect((await download(new Request("http://x"), P(DOC))).status).toBe(404);
    expect(createDownloadUrl).not.toHaveBeenCalled();
  });
});

describe("renaming and deleting", () => {
  it("updates only what was sent, scoped to the session's practice", async () => {
    tables.documents = { data: docRow };
    expect((await patchDoc(body("PATCH", { title: "Renamed" }), P(DOC))).status).toBe(200);
    expect(calls.find((c) => c.op === "update")?.values).toEqual({ title: "Renamed" });
    expect((await patchDoc(body("PATCH", {}), P(DOC))).status).toBe(422);
    expect((await patchDoc(body("PATCH", { storagePath: "elsewhere" }), P(DOC))).status).toBe(422);
    tables.documents = { data: null, error: { code: "42501", message: "rls" } };
    expect((await patchDoc(body("PATCH", { category: "radiograph" }), P(DOC))).status).toBe(403);
  });

  it("deletes through the database function and reports its refusals", async () => {
    rpcs.delete_document = { data: { deleted: true } };
    const res = await deleteDoc(body("DELETE", { reason: "Uploaded twice" }), P(DOC));
    expect(res.status).toBe(200);
    expect(rpcCalls).toContainEqual({ name: "delete_document", args: { p_document_id: DOC, p_reason: "Uploaded twice" } });
    rpcs.delete_document = { data: null, error: { code: "42501", message: "no" } };
    expect((await deleteDoc(body("DELETE", { reason: null }), P(DOC))).status).toBe(403);
    rpcs.delete_document = { data: null, error: { code: "P0002", message: "gone" } };
    expect((await deleteDoc(body("DELETE", { reason: null }), P(DOC))).status).toBe(404);
  });

  it("accepts a delete with no body at all", async () => {
    rpcs.delete_document = { data: { deleted: true } };
    expect((await deleteDoc(new Request("http://x", { method: "DELETE" }), P(DOC))).status).toBe(200);
  });
});

describe("listing", () => {
  it("only ever lists this practice's ready documents", async () => {
    tables.documents = { data: [docRow] };
    tables.users = { data: [] };
    const res = await listDocs(new Request("http://x/api/documents?scope=practice&category=invoice"));
    expect(res.status).toBe(200);
    expect((await res.json()).data[0]).toMatchObject({ id: DOC, isClinical: false, title: "Consent form" });
    expect((await listDocs(new Request("http://x/api/documents?limit=5000"))).status).toBe(422);
    expect((await listDocs(new Request("http://x/api/documents?category=nonsense"))).status).toBe(422);
  });
});
