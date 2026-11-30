import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseWebhookPayload } from "@/lib/whatsapp/parse";
import { verifyWebhookSignature } from "@/lib/whatsapp/signature";
import { DEFAULT_SIM_NUMBER, buildSimulatedInbound, isSimulatedNumber } from "@/lib/whatsapp/simulate";

const requirePracticeContext = vi.fn();
vi.mock("@/lib/api/auth", () => ({ requirePracticeContext: (...a: unknown[]) => requirePracticeContext(...a) }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => ({ marker: "admin" }) }));

const ensureSimulatorAccount = vi.fn(async (..._a: unknown[]) => "900000000001");
const loadSimulatorState = vi.fn(async (..._a: unknown[]) => ({ messages: [], conversation: null, handoffs: [], appointmentRequests: [] }));
const resetSimulatedCustomer = vi.fn(async (..._a: unknown[]) => {});
const recentJobProblems = vi.fn(async (..._a: unknown[]) => [] as unknown[]);
const knowledgeCounts = vi.fn(async (..._a: unknown[]) => ({ services: 0, faqs: 0 }));
const seedSampleKnowledge = vi.fn(async (..._a: unknown[]) => ({ seeded: true }));
vi.mock("@/lib/database/simulator", () => ({
  ensureSimulatorAccount: (...a: unknown[]) => ensureSimulatorAccount(...a),
  loadSimulatorState: (...a: unknown[]) => loadSimulatorState(...a),
  resetSimulatedCustomer: (...a: unknown[]) => resetSimulatedCustomer(...a),
  recentJobProblems: (...a: unknown[]) => recentJobProblems(...a),
  knowledgeCounts: (...a: unknown[]) => knowledgeCounts(...a),
  seedSampleKnowledge: (...a: unknown[]) => seedSampleKnowledge(...a),
}));

const runPendingJobs = vi.fn(async (..._a: unknown[]) => ({ ran: 0, completed: 0, retried: 0, dead: 0 }));
vi.mock("@/lib/jobs/run", () => ({ runPendingJobs: (...a: unknown[]) => runPendingJobs(...a) }));

const webhookRequests: Request[] = [];
let webhookStatus = 200;
vi.mock("@/app/api/webhooks/whatsapp/route", () => ({
  POST: async (req: Request) => { webhookRequests.push(req); return new Response("{}", { status: webhookStatus }); },
}));

import { DELETE, GET, POST, PUT } from "@/app/api/dev/simulator/route";

const SECRET = "sim-secret";
const post = (body: unknown) => POST(new Request("http://x/api/dev/simulator", { method: "POST", body: JSON.stringify(body) }));

beforeEach(() => {
  vi.restoreAllMocks(); webhookRequests.length = 0; webhookStatus = 200;
  ensureSimulatorAccount.mockClear(); loadSimulatorState.mockClear(); resetSimulatedCustomer.mockClear(); runPendingJobs.mockClear();
  recentJobProblems.mockClear(); seedSampleKnowledge.mockClear(); knowledgeCounts.mockClear();
  vi.stubEnv("WHATSAPP_MODE", "mock");
  vi.stubEnv("WHATSAPP_APP_SECRET", SECRET);
  requirePracticeContext.mockReset();
  requirePracticeContext.mockResolvedValue({ practiceId: "practice-1", role: "organisation_owner", user: { id: "u1" } });
});

describe("simulator is impossible to use against real WhatsApp", () => {
  it("answers 404 to every method when WHATSAPP_MODE is live, touching nothing", async () => {
    vi.stubEnv("WHATSAPP_MODE", "live");
    expect((await GET(new Request("http://x/api/dev/simulator"))).status).toBe(404);
    expect((await post({ text: "hi" })).status).toBe(404);
    expect((await DELETE(new Request("http://x/api/dev/simulator", { method: "DELETE" }))).status).toBe(404);
    expect(webhookRequests).toHaveLength(0);
    expect(ensureSimulatorAccount).not.toHaveBeenCalled();
    expect(resetSimulatedCustomer).not.toHaveBeenCalled();
  });

  it("requires the knowledge.publish permission", async () => {
    await GET(new Request("http://x/api/dev/simulator"));
    expect(requirePracticeContext).toHaveBeenCalledWith({ permission: "knowledge.publish" });
  });

  it("only accepts reserved test numbers, so a real customer's number can never be simulated or deleted", async () => {
    for (const from of ["447912345678", "15551234567", "4477009123", "44770090012345", "447700901001", "447700999999"]) {
      expect((await post({ text: "hi", from })).status).toBe(422);
      expect((await DELETE(new Request(`http://x/api/dev/simulator?from=${from}`, { method: "DELETE" }))).status).toBe(422);
      expect((await GET(new Request(`http://x/api/dev/simulator?from=${from}`))).status).toBe(422);
    }
    expect(webhookRequests).toHaveLength(0);
    expect(resetSimulatedCustomer).not.toHaveBeenCalled();
  });
});

describe("POST /api/dev/simulator", () => {
  it("sends a correctly SIGNED fake message through the real webhook handler, then runs the queue", async () => {
    const res = await post({ text: "How much is a check-up?" });
    expect(res.status).toBe(201);
    expect(webhookRequests).toHaveLength(1);

    const req = webhookRequests[0];
    const raw = await req.text();
    expect(verifyWebhookSignature(raw, req.headers.get("x-hub-signature-256"), SECRET)).toBe(true);
    const [event] = parseWebhookPayload(JSON.parse(raw));
    expect(event).toMatchObject({ kind: "message", phoneNumberId: "900000000001", waId: DEFAULT_SIM_NUMBER, body: "How much is a check-up?" });
    expect(runPendingJobs).toHaveBeenCalled();
    expect(loadSimulatorState).toHaveBeenCalledWith(expect.anything(), "practice-1", DEFAULT_SIM_NUMBER);
    expect((await res.json()).data.engine).toEqual({ whatsapp: "mock", ai: "mock" });
  });

  it("keeps running jobs until the queue is quiet (reply, then its send job)", async () => {
    runPendingJobs.mockResolvedValueOnce({ ran: 1, completed: 1, retried: 0, dead: 0 }).mockResolvedValueOnce({ ran: 1, completed: 1, retried: 0, dead: 0 });
    await post({ text: "hi" });
    expect(runPendingJobs).toHaveBeenCalledTimes(3);
  });

  it("reports failed background jobs instead of returning a silent chat", async () => {
    recentJobProblems.mockResolvedValueOnce([{ type: "process_inbound_message", status: "failed", error: "Could not find the function public.apply_ai_decision", hint: "A database migration is missing." }]);
    const res = await post({ text: "hi" });
    expect(res.status).toBe(201);
    expect((await res.json()).data.warnings).toEqual([expect.objectContaining({ type: "process_inbound_message", hint: "A database migration is missing." })]);
  });

  it("validates the message", async () => {
    expect((await post({ text: "   " })).status).toBe(422);
    expect((await post({ text: "x".repeat(1001) })).status).toBe(422);
    expect((await post({})).status).toBe(422);
  });

  it("explains how to fix a missing app secret, and a webhook that rejects the message", async () => {
    vi.stubEnv("WHATSAPP_APP_SECRET", "");
    const res = await post({ text: "hi" });
    expect(res.status).toBe(400);
    expect((await res.json()).error.message).toMatch(/WHATSAPP_APP_SECRET/);

    vi.stubEnv("WHATSAPP_APP_SECRET", SECRET);
    webhookStatus = 500;
    const failed = await post({ text: "hi" });
    expect(failed.status).toBe(502);
    expect((await failed.json()).error.message).toMatch(/migrations 5 and 7/);
  });
});

describe("PUT /api/dev/simulator (load sample data)", () => {
  it("loads sample data for the caller's practice and reports the counts", async () => {
    knowledgeCounts.mockResolvedValueOnce({ services: 6, faqs: 4 });
    const res = await PUT();
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({ seeded: true, knowledge: { services: 6, faqs: 4 } });
    expect(seedSampleKnowledge).toHaveBeenCalledWith(expect.anything(), "practice-1");
  });

  it("is dead in live mode and for non-owners", async () => {
    vi.stubEnv("WHATSAPP_MODE", "live");
    expect((await PUT()).status).toBe(404);
    expect(seedSampleKnowledge).not.toHaveBeenCalled();
    vi.stubEnv("WHATSAPP_MODE", "mock");
    await PUT();
    expect(requirePracticeContext).toHaveBeenCalledWith({ permission: "knowledge.publish" });
  });

  it("GET reports how much practice information exists so the page can offer the sample data", async () => {
    knowledgeCounts.mockResolvedValueOnce({ services: 0, faqs: 0 });
    const res = await GET(new Request("http://x/api/dev/simulator"));
    expect((await res.json()).data.knowledge).toEqual({ services: 0, faqs: 0 });
  });
});

describe("DELETE /api/dev/simulator", () => {
  it("resets only the given simulated customer in the caller's practice", async () => {
    const res = await DELETE(new Request("http://x/api/dev/simulator?from=447700900002", { method: "DELETE" }));
    expect(res.status).toBe(200);
    expect(resetSimulatedCustomer).toHaveBeenCalledWith(expect.anything(), "practice-1", "447700900002");
  });
});

describe("simulated message builder", () => {
  it("only treats Ofcom's reserved drama range as simulated", () => {
    expect(isSimulatedNumber("447700900001")).toBe(true);
    expect(isSimulatedNumber("447700900999")).toBe(true);
    expect(isSimulatedNumber("447700900000")).toBe(true);
    for (const n of ["447700901000", "447700999999", "447912345678", "07700900001", "4477009001", ""]) expect(isSimulatedNumber(n)).toBe(false);
  });
  it("produces a payload the real parser understands, clearly labelled as simulated", () => {
    const payload = buildSimulatedInbound({ phoneNumberId: "9000", from: "447700900001", text: "Hello" });
    expect(JSON.stringify(payload)).toContain("SIMULATED");
    expect(parseWebhookPayload(payload)).toHaveLength(1);
  });
});
