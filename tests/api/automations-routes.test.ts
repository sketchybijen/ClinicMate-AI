import { beforeEach, describe, expect, it, vi } from "vitest";
import { roleHasPermission, type Permission, type Role } from "@/lib/auth/permissions";
import { ApiError } from "@/lib/api/errors";

const PRACTICE = "11111111-1111-4111-8111-111111111111";
const OTHER = "44444444-4444-4444-8444-444444444444";
let role: Role = "practice_manager";
let signedIn = true;
let saved: unknown[] = [];
const upserts: unknown[] = [];
let upsertError: { code?: string; message: string } | null = null;
const adminRpc = vi.fn(async () => ({ data: { unanswered_enquiry: 2 }, error: null }));

const supabase = {
  from: () => {
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq"]) q[m] = () => q;
    q.overrideTypes = () => q;
    q.upsert = (v: unknown) => { upserts.push(v); return Promise.resolve({ error: upsertError }); };
    q.then = (res: (v: unknown) => unknown) => res({ data: saved, error: null });
    return q;
  },
};
vi.mock("server-only", () => ({}));
const requirePracticeContext = vi.fn();
vi.mock("@/lib/api/auth", () => ({ requirePracticeContext: (...a: unknown[]) => requirePracticeContext(...a) }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => ({ rpc: (...a: unknown[]) => (adminRpc as (...x: unknown[]) => unknown)(...a) }) }));

import { GET, PUT } from "@/app/api/automations/route";
import { POST as runNow } from "@/app/api/automations/run/route";
import { GET as cron } from "@/app/api/cron/automations/route";

const put = (body: unknown) => new Request("http://x", { method: "PUT", body: JSON.stringify(body) });
const valid = { ruleType: "unanswered_enquiry", enabled: true, thresholdHours: 6, priority: "high", assignedTo: null };

beforeEach(() => {
  role = "practice_manager"; signedIn = true; saved = []; upserts.length = 0; upsertError = null; adminRpc.mockClear();
  vi.stubEnv("CRON_SECRET", "s3cret");
  requirePracticeContext.mockReset();
  requirePracticeContext.mockImplementation(async (opts?: { permission?: Permission | Permission[] }) => {
    if (!signedIn) throw new ApiError(401, "unauthorized", "Authentication required");
    const needed = opts?.permission === undefined ? [] : [opts.permission].flat();
    if (needed.some((p) => !roleHasPermission(role, p))) throw new ApiError(403, "forbidden", "no");
    return { supabase, practiceId: PRACTICE, role, user: { id: "u" } };
  });
});

describe("automation routes", () => {
  it("lists all three rules with defaults when nothing is saved, and merges saved values", async () => {
    let body = (await (await GET()).json()).data;
    expect(body.map((r: { ruleType: string }) => r.ruleType)).toEqual(["unanswered_enquiry", "new_lead_no_contact", "awaiting_patient_chase"]);
    expect(body[0]).toMatchObject({ thresholdHours: 4, enabled: true, isDefault: true });
    saved = [{ rule_type: "unanswered_enquiry", enabled: false, threshold_hours: 9, priority: "high", assigned_to: OTHER }];
    body = (await (await GET()).json()).data;
    expect(body[0]).toMatchObject({ thresholdHours: 9, enabled: false, priority: "high", assignedTo: OTHER, isDefault: false });
  });

  it("requires sign-in and the automations.manage permission", async () => {
    signedIn = false;
    expect((await PUT(put(valid))).status).toBe(401);
    expect((await runNow()).status).toBe(401);
    signedIn = true; role = "receptionist";
    expect((await PUT(put(valid))).status).toBe(403);
    expect((await runNow()).status).toBe(403);
    expect(upserts).toHaveLength(0); expect(adminRpc).not.toHaveBeenCalled();
    expect((await GET()).status).toBe(200);   // any member may read
  });

  it("saves a rule for the SESSION's practice and rejects bad input", async () => {
    const res = await PUT(put({ ...valid, practice_id: "someone-else" }));
    expect(res.status).toBe(422);   // unknown keys are refused, never trusted
    expect((await PUT(put(valid))).status).toBe(200);
    expect(upserts[0]).toMatchObject({ practice_id: PRACTICE, rule_type: "unanswered_enquiry", threshold_hours: 6 });
    for (const bad of [{ ...valid, ruleType: "send_marketing" }, { ...valid, thresholdHours: 0 }, { ...valid, thresholdHours: 5000 }, { ...valid, priority: "urgent" }, { ...valid, assignedTo: "nope" }]) {
      expect((await PUT(put(bad))).status).toBe(422);
    }
    upsertError = { code: "23514", message: "no access" };
    expect((await PUT(put(valid))).status).toBe(422);
  });

  it("'check now' runs only the signed-in practice, taken from the session", async () => {
    const res = await runNow();
    expect(res.status).toBe(200);
    expect(adminRpc).toHaveBeenCalledWith("run_automations", { p_practice_id: PRACTICE });
  });

  it("the cron endpoint needs the secret and runs every practice", async () => {
    expect((await cron(new Request("http://x"))).status).toBe(401);
    expect((await cron(new Request("http://x", { headers: { authorization: "Bearer wrong" } }))).status).toBe(401);
    expect(adminRpc).not.toHaveBeenCalled();
    expect((await cron(new Request("http://x", { headers: { authorization: "Bearer s3cret" } }))).status).toBe(200);
    expect(adminRpc).toHaveBeenCalledWith("run_automations", { p_practice_id: null });
  });
});
