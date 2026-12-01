import { beforeEach, describe, expect, it, vi } from "vitest";
import { roleHasPermission, type Permission, type Role } from "@/lib/auth/permissions";
import { ApiError } from "@/lib/api/errors";

/** Import and export routes with a scripted Supabase fake. */
const PRACTICE = "11111111-1111-4111-8111-111111111111";
const RUN = "22222222-2222-4222-8222-222222222222";
let role: Role = "practice_manager";
let signedIn = true;
let tables: Record<string, { data: unknown; error?: { code?: string; message: string } | null }> = {};
let rpcs: Record<string, { data: unknown; error?: { code?: string; message: string } | null }> = {};
const rpcCalls: { name: string; args: Record<string, unknown> }[] = [];
const adminRpcCalls: { name: string; args: Record<string, unknown> }[] = [];

function chain(table: string) {
  const q: Record<string, unknown> = {};
  for (const m of ["select", "eq", "order", "limit", "range"]) q[m] = () => q;
  const resolve = () => { const r = tables[table] ?? { data: null }; return { data: r.data, error: r.error ?? null }; };
  const thenable = () => { const p = Promise.resolve(resolve()) as Promise<unknown> & { overrideTypes?: () => unknown }; p.overrideTypes = () => p; return p; };
  q.maybeSingle = thenable; q.single = thenable;
  q.overrideTypes = () => q;
  q.then = (res: (v: unknown) => unknown) => res(resolve());
  return q;
}
const supabase = {
  from: (t: string) => chain(t),
  rpc: async (name: string, args: Record<string, unknown>) => { rpcCalls.push({ name, args }); const r = rpcs[name] ?? { data: null }; return { data: r.data, error: r.error ?? null }; },
};

vi.mock("server-only", () => ({}));
const requirePracticeContext = vi.fn();
vi.mock("@/lib/api/auth", () => ({ requirePracticeContext: (...a: unknown[]) => requirePracticeContext(...a) }));
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: () => ({
    rpc: async (name: string, args: Record<string, unknown>) => {
      adminRpcCalls.push({ name, args });
      const r = rpcs[name] ?? { data: RUN };
      return { data: r.data, error: r.error ?? null };
    },
  }),
}));
const runPendingJobs = vi.fn(async () => ({ ran: 1 }));
vi.mock("@/lib/jobs/run", () => ({ runPendingJobs: (...a: unknown[]) => (runPendingJobs as (...x: unknown[]) => unknown)(...a) }));

import { POST as preview } from "@/app/api/imports/preview/route";
import { GET as listRuns, POST as startImport } from "@/app/api/imports/route";
import { GET as getRun } from "@/app/api/imports/[id]/route";
import { GET as exportPatients } from "@/app/api/patients/export/route";

const post = (b: unknown) => new Request("http://x/api", { method: "POST", body: JSON.stringify(b), headers: { "Content-Type": "application/json" } });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const P = (id: string) => ({ params: Promise.resolve({ id }) }) as any;
const code = async (r: Response) => (await r.json()).error?.code;
const CSV = "First Name,Surname,DOB,Email\nJane,Synthetic,05/06/1990,jane@example.com\nSam,Synthetic,,sam@example.com";
const file = (csv = CSV) => ({ fileName: "patients.csv", csv });
const runRow = {
  id: RUN, file_name: "patients.csv", status: "pending", total_rows: 2, processed_rows: 0, created_count: 0,
  linked_count: 0, review_count: 0, failed_count: 0, errors: [], started_at: null, finished_at: null, created_at: "2026-12-01T10:00:00Z",
};

beforeEach(() => {
  role = "practice_manager"; signedIn = true; tables = {}; rpcs = {}; rpcCalls.length = 0; adminRpcCalls.length = 0; runPendingJobs.mockClear();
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
      await preview(post(file())), await startImport(post(file())), await listRuns(new Request("http://x/api/imports")),
      await getRun(new Request("http://x"), P(RUN)), await exportPatients(new Request("http://x/api/patients/export")),
    ]) expect(res.status).toBe(401);
  });

  it("only owners and managers may import; receptionists and dentists may not, and nothing is staged", async () => {
    for (const r of ["receptionist", "dentist", "admin_staff"] as Role[]) {
      role = r;
      expect((await preview(post(file()))).status).toBe(403);
      expect((await startImport(post(file()))).status).toBe(403);
      expect((await listRuns(new Request("http://x/api/imports"))).status).toBe(403);
      expect((await exportPatients(new Request("http://x/api/patients/export"))).status).toBe(403);
    }
    expect(adminRpcCalls).toHaveLength(0);
    expect(runPendingJobs).not.toHaveBeenCalled();
  });
});

describe("previewing a file", () => {
  it("shows the detected columns and how the rows are read, and stages nothing", async () => {
    const res = await preview(post(file()));
    expect(res.status).toBe(200);
    const d = (await res.json()).data;
    expect(d.hasHeaderRow).toBe(true);
    expect(d.mapping).toEqual({ firstName: 0, lastName: 1, dateOfBirth: 2, email: 3 });
    expect(d.totalRows).toBe(2);
    expect(d.importableRows).toBe(2);
    expect(d.sample[0]).toMatchObject({ rowNumber: 2, values: { firstName: "Jane", dateOfBirth: "1990-06-05" } });
    expect(adminRpcCalls).toHaveLength(0);
  });

  it("reports rows it cannot read without refusing the whole file", async () => {
    const csv = "First Name,Surname,DOB,Email\nJane,Synthetic,nonsense,jane@example.com\n,,,\n";
    const d = (await (await preview(post(file(csv)))).json()).data;
    expect(d.problemCount).toBe(2);
    expect(d.problems[0]).toEqual({ row: 2, problems: ["the date of birth could not be read"] });
    expect(d.importableRows).toBe(0);
  });

  it("refuses an unreadable, empty or oversized file", async () => {
    expect(await code(await preview(post(file('a,b\n"unclosed'))))).toBe("invalid_csv");
    expect((await preview(post(file("\n\n")))).status).toBe(422);
    expect((await preview(post(file("First Name,Email")))).status).toBe(422);     // headings only
    const huge = ["First Name"].concat(Array.from({ length: 20001 }, (_, i) => `P${i}`)).join("\n");
    expect(await code(await preview(post(file(huge))))).toBe("too_many_rows");
  });

  it("accepts a file with no heading row when told so, and an explicit mapping", async () => {
    const d = (await (await preview(post({ ...file("Jane,Synthetic\nSam,Synthetic"), hasHeaderRow: false, mapping: { firstName: 0, lastName: 1 } }))).json()).data;
    expect(d.totalRows).toBe(2);
    expect(d.sample[0].rowNumber).toBe(1);
    expect(d.headers).toEqual(["Column 1", "Column 2"]);
  });
});

describe("starting an import", () => {
  it("stages the readable rows for the SESSION's practice and starts the job", async () => {
    tables.import_runs = { data: runRow };
    const res = await startImport(post(file()));
    expect(res.status).toBe(201);
    const call = adminRpcCalls.find((c) => c.name === "start_import_run");
    expect(call?.args).toMatchObject({ p_practice_id: PRACTICE, p_file_name: "patients.csv", p_started_by: "u" });
    expect((call?.args.p_rows as unknown[]).length).toBe(2);
    expect(runPendingJobs).toHaveBeenCalled();
    expect((await res.json()).data.staged).toBe(2);
  });

  it("leaves out rows it cannot read and says which they were", async () => {
    tables.import_runs = { data: runRow };
    const csv = "First Name,Surname,DOB,Email\nJane,Synthetic,05/06/1990,jane@example.com\n,,,\n";
    const d = (await (await startImport(post(file(csv)))).json()).data;
    expect(d.staged).toBe(1);
    expect(d.skipped).toEqual([{ row: 3, problems: ["the row has no name and no contact details"] }]);
  });

  it("refuses when no column matches and when no row is usable", async () => {
    expect(await code(await startImport(post(file("Balance,Notes\n10,hello"))))).toBe("no_columns_mapped");
    expect(await code(await startImport(post({ ...file("Email\nnot-an-email"), mapping: { email: 0 } })))).toBe("nothing_to_import");
    expect(adminRpcCalls).toHaveLength(0);
  });

  it("ignores a practice id in the request body", async () => {
    expect((await startImport(post({ ...file(), practiceId: "someone-else" }))).status).toBe(422);
    expect(JSON.stringify(adminRpcCalls)).not.toContain("someone-else");
  });

  it("passes a database refusal on as a readable message", async () => {
    rpcs.start_import_run = { data: null, error: { code: "22023", message: "that file has too many rows (20000 maximum)" } };
    const res = await startImport(post(file()));
    expect(res.status).toBe(422);
    expect(await code(res)).toBe("invalid_csv");
  });
});

describe("watching an import", () => {
  it("lists recent runs and reports one, 404ing for another practice's", async () => {
    tables.import_runs = { data: [runRow] };
    const list = await listRuns(new Request("http://x/api/imports?limit=5"));
    expect((await list.json()).data[0]).toMatchObject({ id: RUN, fileName: "patients.csv", totalRows: 2 });
    tables.import_runs = { data: runRow };
    expect((await getRun(new Request("http://x"), P(RUN))).status).toBe(200);
    tables.import_runs = { data: null };
    expect((await getRun(new Request("http://x"), P(RUN))).status).toBe(404);
  });
});

describe("exporting patients", () => {
  const patient = {
    id: "p1", first_name: "Jane", last_name: "Synthetic", date_of_birth: "1990-06-05", status: "active",
    source: "manual", opted_out: false, created_at: "2026-12-01T10:00:00Z",
    patient_contacts: [{ kind: "mobile", value: "+447700900123", is_primary: true }, { kind: "email", value: "jane@example.com", is_primary: true }],
  };

  it("returns a CSV download with the primary contact details, and records the export first", async () => {
    tables.patients = { data: [patient] };
    const res = await exportPatients(new Request("http://x/api/patients/export?status=active"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/csv");
    expect(res.headers.get("content-disposition")).toMatch(/attachment; filename="patients-\d{4}-\d{2}-\d{2}\.csv"/);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.text();
    expect(body.split("\r\n")[0]).toBe("patient_id,first_name,last_name,date_of_birth,status,source,opted_out,mobile,other_phone,email,created_at");
    expect(body).toContain("'+447700900123");     // a phone number is not left to look like a formula
    expect(body).toContain("jane@example.com");
    expect(rpcCalls).toContainEqual({ name: "log_export", args: { p_practice_id: PRACTICE, p_kind: "patients_csv", p_count: 1 } });
  });

  it("hands over nothing if the export cannot be recorded", async () => {
    tables.patients = { data: [patient] };
    rpcs.log_export = { data: null, error: { code: "42501", message: "no" } };
    const res = await exportPatients(new Request("http://x/api/patients/export"));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.headers.get("content-type")).not.toContain("text/csv");
  });

  it("refuses a silly row limit or an unknown status", async () => {
    tables.patients = { data: [] };
    expect((await exportPatients(new Request("http://x/api/patients/export?limit=999999"))).status).toBe(422);
    expect((await exportPatients(new Request("http://x/api/patients/export?status=everything"))).status).toBe(422);
  });
});
