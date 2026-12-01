import { beforeEach, describe, expect, it, vi } from "vitest";
import { roleHasPermission, type Permission, type Role } from "@/lib/auth/permissions";
import { ApiError } from "@/lib/api/errors";
import { mockPmsAdapter } from "@/lib/integrations/adapter";
import { toImportRow } from "@/lib/integrations/sync";

const PRACTICE = "11111111-1111-4111-8111-111111111111";
const INTEGRATION = "22222222-2222-4222-8222-222222222222";
const RUN = "33333333-3333-4333-8333-333333333333";
let role: Role = "practice_manager";
let signedIn = true;
let tables: Record<string, { data: unknown; error?: { code?: string; message: string } | null }> = {};
let rpcs: Record<string, { data: unknown; error?: { code?: string; message: string } | null }> = {};
const adminRpcCalls: { name: string; args: Record<string, unknown> }[] = [];
const writes: { table: string; op: string; values?: unknown }[] = [];

function chain(table: string, record = true) {
  let op = "select"; let values: unknown;
  const q: Record<string, unknown> = {};
  for (const m of ["select", "eq", "order", "limit"]) q[m] = () => q;
  q.insert = (v: unknown) => { op = "insert"; values = v; return q; };
  q.update = (v: unknown) => { op = "update"; values = v; return q; };
  const resolve = () => { if (record) writes.push({ table, op, values }); const r = tables[table] ?? { data: null }; return { data: r.data, error: r.error ?? null }; };
  const thenable = () => { const p = Promise.resolve(resolve()) as Promise<unknown> & { overrideTypes?: () => unknown }; p.overrideTypes = () => p; return p; };
  q.maybeSingle = thenable; q.single = thenable;
  q.overrideTypes = () => q;
  q.then = (res: (v: unknown) => unknown) => res(resolve());
  return q;
}
const supabase = { from: (t: string) => chain(t), rpc: async () => ({ data: null, error: null }) };

vi.mock("server-only", () => ({}));
const requirePracticeContext = vi.fn();
vi.mock("@/lib/api/auth", () => ({ requirePracticeContext: (...a: unknown[]) => requirePracticeContext(...a) }));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: () => ({
    from: (t: string) => chain(t, false),
    rpc: async (name: string, args: Record<string, unknown>) => {
      adminRpcCalls.push({ name, args });
      const r = rpcs[name] ?? { data: name === "start_import_run" ? RUN : null };
      return { data: r.data, error: r.error ?? null };
    },
  }),
}));
vi.mock("@/lib/jobs/run", () => ({ runPendingJobs: vi.fn(async () => ({ ran: 1 })) }));
vi.mock("@/lib/security/crypto", () => ({
  encryptSecret: (v: string) => `enc:${v}`,
  decryptSecret: (v: string) => v.replace(/^enc:/, ""),
}));

import { GET as listIntegrations, PUT as putIntegration } from "@/app/api/integrations/route";
import { PUT as putCredentials, DELETE as disconnect } from "@/app/api/integrations/[provider]/credentials/route";
import { POST as syncNow } from "@/app/api/integrations/[provider]/sync/route";

const body = (m: string, b: unknown) => new Request("http://x/api", { method: m, body: JSON.stringify(b), headers: { "Content-Type": "application/json" } });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const P = (provider: string) => ({ params: Promise.resolve({ provider }) }) as any;
const code = async (r: Response) => (await r.json()).error?.code;
const row = (over: Record<string, unknown> = {}) => ({
  id: INTEGRATION, practice_id: PRACTICE, provider: "mock_pms", status: "connected", settings: {},
  credentials_encrypted: `enc:${JSON.stringify({ apiKey: "good" })}`, sync_patients: true, last_sync_at: null,
  last_sync_run_id: null, last_error: null, ...over,
});

beforeEach(() => {
  role = "practice_manager"; signedIn = true; tables = {}; rpcs = {}; adminRpcCalls.length = 0; writes.length = 0;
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
    for (const res of [
      await listIntegrations(), await putIntegration(body("PUT", { provider: "mock_pms" })),
      await putCredentials(body("PUT", { credentials: { apiKey: "x" } }), P("mock_pms")),
      await disconnect(new Request("http://x", { method: "DELETE" }), P("mock_pms")),
      await syncNow(new Request("http://x", { method: "POST" }), P("mock_pms")),
    ]) expect(res.status).toBe(401);
  });

  it("any member may look; only integrations.manage may change or sync", async () => {
    tables.integrations = { data: [row()] };
    for (const r of ["receptionist", "dentist", "admin_staff"] as Role[]) {
      role = r;
      expect((await listIntegrations()).status).toBe(200);
      expect((await putIntegration(body("PUT", { provider: "mock_pms" }))).status).toBe(403);
      expect((await putCredentials(body("PUT", { credentials: { apiKey: "x" } }), P("mock_pms"))).status).toBe(403);
      expect((await syncNow(new Request("http://x", { method: "POST" }), P("mock_pms"))).status).toBe(403);
    }
    expect(adminRpcCalls).toHaveLength(0);
  });
});

describe("listing and saving a connection", () => {
  it("never returns the stored credentials", async () => {
    tables.integrations = { data: [row()] };
    const d = (await (await listIntegrations()).json()).data[0];
    expect(d).toMatchObject({ provider: "mock_pms", status: "connected", syncPatients: true });
    expect(JSON.stringify(d)).not.toContain("apiKey");
    expect(JSON.stringify(d)).not.toContain("enc:");
  });

  it("saves settings for the session's practice and refuses an unknown system", async () => {
    tables.integrations = { data: row() };
    const res = await putIntegration(body("PUT", { provider: "mock_pms", settings: { site: "main" }, syncPatients: false }));
    expect(res.status).toBe(200);
    expect(writes.find((w) => w.op === "update")?.values).toEqual({ settings: { site: "main" }, sync_patients: false });
    expect((await putIntegration(body("PUT", { provider: "dentally" }))).status).toBe(422);
    expect((await putIntegration(body("PUT", { provider: "mock_pms", status: "connected" }))).status).toBe(422);
    expect((await putIntegration(body("PUT", { provider: "mock_pms", practiceId: "other" }))).status).toBe(422);
  });
});

describe("credentials", () => {
  it("tests the key before saving it, and stores it encrypted", async () => {
    tables.integrations = { data: row({ status: "disconnected", credentials_encrypted: null }) };
    const res = await putCredentials(body("PUT", { credentials: { apiKey: "good" } }), P("mock_pms"));
    expect(res.status).toBe(200);
    const call = adminRpcCalls.find((c) => c.name === "set_integration_credentials");
    expect(call?.args.p_practice_id).toBe(PRACTICE);
    expect(String(call?.args.p_encrypted).startsWith("enc:")).toBe(true);
  });

  it("saves nothing when the system refuses the key", async () => {
    tables.integrations = { data: row({ status: "disconnected", credentials_encrypted: null }) };
    const res = await putCredentials(body("PUT", { credentials: { apiKey: "wrong" } }), P("mock_pms"));
    expect(res.status).toBe(422);
    expect(await code(res)).toBe("connection_failed");
    expect(adminRpcCalls.some((c) => c.name === "set_integration_credentials")).toBe(false);
  });

  it("404s for an unknown system or a connection that has not been added", async () => {
    tables.integrations = { data: row() };
    expect((await putCredentials(body("PUT", { credentials: { apiKey: "good" } }), P("some_vendor"))).status).toBe(404);
    tables.integrations = { data: null };
    expect((await putCredentials(body("PUT", { credentials: { apiKey: "good" } }), P("mock_pms"))).status).toBe(404);
  });

  it("disconnecting clears the stored key", async () => {
    const res = await disconnect(new Request("http://x", { method: "DELETE" }), P("mock_pms"));
    expect(res.status).toBe(200);
    expect(adminRpcCalls).toContainEqual({ name: "set_integration_credentials", args: { p_practice_id: PRACTICE, p_provider: "mock_pms", p_encrypted: null } });
  });
});

describe("syncing", () => {
  it("stages what it finds as a pms import run and records the sync", async () => {
    tables.integrations = { data: row() };
    const res = await syncNow(new Request("http://x", { method: "POST" }), P("mock_pms"));
    expect(res.status).toBe(200);
    const start = adminRpcCalls.find((c) => c.name === "start_import_run");
    expect(start?.args).toMatchObject({ p_practice_id: PRACTICE, p_kind: "pms_patients", p_started_by: "u" });
    expect((start?.args.p_rows as unknown[]).length).toBeGreaterThan(0);
    expect(adminRpcCalls).toContainEqual({ name: "record_integration_sync", args: { p_integration_id: INTEGRATION, p_run_id: RUN, p_error: null } });
    expect((await res.json()).data.outcome).toBe("started");
  });

  it("refuses when the system is not connected, and records a failure", async () => {
    tables.integrations = { data: row({ status: "disconnected", credentials_encrypted: null }) };
    const res = await syncNow(new Request("http://x", { method: "POST" }), P("mock_pms"));
    expect(res.status).toBe(422);
    expect(await code(res)).toBe("sync_failed");
    expect(adminRpcCalls.some((c) => c.name === "start_import_run")).toBe(false);
  });

  it("records the reason when the other system fails, and stages nothing", async () => {
    tables.integrations = { data: row({ credentials_encrypted: "not-decryptable-json" }) };
    const res = await syncNow(new Request("http://x", { method: "POST" }), P("mock_pms"));
    expect(res.status).toBe(422);
    const failure = adminRpcCalls.find((c) => c.name === "record_integration_sync");
    expect(failure?.args.p_error).toBeTruthy();
    expect(adminRpcCalls.some((c) => c.name === "start_import_run")).toBe(false);
  });

  it("404s for a system with no adapter", async () => {
    tables.integrations = { data: row() };
    expect((await syncNow(new Request("http://x", { method: "POST" }), P("dentally"))).status).toBe(404);
  });
});

describe("the mock adapter", () => {
  it("produces only obviously synthetic records", async () => {
    const patients = await mockPmsAdapter.listPatients({ credentials: { apiKey: "good" }, settings: {} }, null, 50);
    expect(patients.length).toBeGreaterThan(0);
    for (const p of patients) {
      expect(p.email).toMatch(/@example\.invalid$/);
      expect(p.mobile).toMatch(/^07700 900/);     // the UK range reserved for fiction
      expect(p.externalId).toMatch(/^MOCK-\d{4}$/);
    }
  });

  it("asks for only what changed once it has synced before", async () => {
    const ctx = { credentials: { apiKey: "good" }, settings: {} };
    const all = await mockPmsAdapter.listPatients(ctx, null, 50);
    const since = await mockPmsAdapter.listPatients(ctx, "2026-12-01T00:00:00Z", 50);
    expect(since.length).toBeLessThan(all.length);
  });

  it("reports a refused key instead of throwing", async () => {
    expect(await mockPmsAdapter.testConnection({ credentials: { apiKey: "wrong" }, settings: {} })).toMatchObject({ ok: false });
    expect(await mockPmsAdapter.testConnection({ credentials: {}, settings: {} })).toMatchObject({ ok: false });
    expect(await mockPmsAdapter.testConnection({ credentials: { apiKey: "good" }, settings: {} })).toMatchObject({ ok: true });
  });

  it("maps an external record onto the same shape an import uses", () => {
    expect(toImportRow({ externalId: "MOCK-0001", firstName: "Avery", lastName: null, email: "a@example.invalid" }))
      .toEqual({ firstName: "Avery", lastName: null, dateOfBirth: null, mobile: null, phone: null, email: "a@example.invalid", externalId: "MOCK-0001", externalSystem: "pms" });
  });
});
