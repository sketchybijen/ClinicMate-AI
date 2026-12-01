import { beforeEach, describe, expect, it, vi } from "vitest";
import { signWebhookBody } from "@/lib/whatsapp/signature";
import { inboundTextPayload, statusPayload } from "../helpers/whatsapp-fixtures";

// ---- mocks ---------------------------------------------------------------
const afterCallbacks: (() => Promise<void> | void)[] = [];
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: (fn: () => Promise<void> | void) => { afterCallbacks.push(fn); } }));

const ingestStore = {
  findAccount: vi.fn(),
  ingestMessage: vi.fn(),
  recordStatus: vi.fn(),
};
const runPendingJobs = vi.fn(async (..._a: unknown[]) => ({ ran: 0, completed: 0, retried: 0, dead: 0 }));
const queueStaffMessage = vi.fn();
const upsert = vi.fn(async (..._a: unknown[]) => ({ error: null as null | { message: string } }));
let accountRow: { practice_id: string } | null = null;
let messageRow: Record<string, unknown> = { id: "msg1", status: "sent", error: null, wa_message_id: "wamid.MOCK.abc" };

vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: () => ({
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      q.select = () => q; q.eq = () => q; q.lt = () => q; q.in = () => q; q.order = () => q; q.limit = () => q;
      q.update = () => q; q.delete = () => q;
      q.overrideTypes = () => q;
      q.maybeSingle = async () => ({ data: table === "whatsapp_accounts" ? accountRow : null, error: null });
      q.single = async () => ({ data: messageRow, error: null });
      q.upsert = upsert;
      // The purge sweep also reads the storage-deletion queue (empty here).
      q.then = (res: (v: unknown) => unknown) => res({ data: [], error: null });
      return q;
    },
    rpc: async (name: string) => ({ data: name === "abandon_stale_uploads" ? 0 : { conversations: 0 }, error: null }),
  }),
}));
vi.mock("@/lib/database/messaging", () => ({ createIngestStore: () => ingestStore, queueStaffMessage: (...a: unknown[]) => queueStaffMessage(...a) }));
vi.mock("@/lib/jobs/run", () => ({ runPendingJobs: (...a: unknown[]) => runPendingJobs(...a) }));

const session = { role: "organisation_owner", practiceId: "practice-1", user: { id: "user-1" }, supabase: null as unknown };
const requirePracticeContext = vi.fn();
vi.mock("@/lib/api/auth", () => ({ requirePracticeContext: (...a: unknown[]) => requirePracticeContext(...a) }));

import { GET as verify, POST as webhook } from "@/app/api/webhooks/whatsapp/route";
import { GET as cronJobs } from "@/app/api/cron/jobs/route";
import { GET as cronPurge } from "@/app/api/cron/purge/route";
import { POST as connect } from "@/app/api/onboarding/whatsapp/route";
import { POST as reply } from "@/app/api/conversations/[id]/reply/route";
import { UnauthorizedStub } from "../helpers/stubs";

const SECRET = "test-app-secret";
const post = (body: unknown, headers: Record<string, string> = {}, raw?: string) => {
  const text = raw ?? JSON.stringify(body);
  return new Request("http://x/api/webhooks/whatsapp", { method: "POST", body: text, headers: { "x-hub-signature-256": signWebhookBody(text, SECRET), ...headers } });
};

beforeEach(() => {
  afterCallbacks.length = 0;
  vi.restoreAllMocks();
  vi.stubEnv("WHATSAPP_APP_SECRET", SECRET);
  vi.stubEnv("WHATSAPP_VERIFY_TOKEN", "verify-me");
  vi.stubEnv("CRON_SECRET", "cron-secret");
  vi.stubEnv("WHATSAPP_MODE", "mock");
  vi.stubEnv("WHATSAPP_TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
  Object.values(ingestStore).forEach((f) => f.mockReset());
  ingestStore.findAccount.mockResolvedValue({ practiceId: "practice-1", status: "connected" });
  ingestStore.ingestMessage.mockResolvedValue({ duplicate: false, jobId: "job-1" });
  ingestStore.recordStatus.mockResolvedValue({ duplicate: false });
  runPendingJobs.mockClear(); queueStaffMessage.mockReset(); upsert.mockClear();
  accountRow = null;
  messageRow = { id: "msg1", status: "sent", error: null, wa_message_id: "wamid.MOCK.abc" };
  requirePracticeContext.mockReset();
  requirePracticeContext.mockResolvedValue(session);
});

describe("GET /api/webhooks/whatsapp (Meta verification)", () => {
  const url = (q: string) => new Request(`http://x/api/webhooks/whatsapp?${q}`);
  it("echoes the challenge when the token matches", async () => {
    const res = await verify(url("hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=12345"));
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("12345");
  });
  it("rejects a wrong token, wrong mode, or missing parameters", async () => {
    for (const q of ["hub.mode=subscribe&hub.verify_token=nope&hub.challenge=1", "hub.mode=unsubscribe&hub.verify_token=verify-me&hub.challenge=1", "hub.mode=subscribe&hub.challenge=1", ""]) {
      expect((await verify(url(q))).status).toBe(403);
    }
  });
  it("rejects everything when no verify token is configured", async () => {
    vi.stubEnv("WHATSAPP_VERIFY_TOKEN", "");
    expect((await verify(url("hub.mode=subscribe&hub.verify_token=&hub.challenge=1"))).status).toBe(403);
  });
});

describe("POST /api/webhooks/whatsapp", () => {
  it("rejects a missing or invalid signature with 401 and stores nothing", async () => {
    const body = JSON.stringify(inboundTextPayload());
    for (const headers of [{ "x-hub-signature-256": "sha256=deadbeef" }, { "x-hub-signature-256": signWebhookBody(body, "wrong-secret") }]) {
      const res = await webhook(new Request("http://x", { method: "POST", body, headers }));
      expect(res.status).toBe(401);
    }
    expect((await webhook(new Request("http://x", { method: "POST", body }))).status).toBe(401);
    expect(ingestStore.findAccount).not.toHaveBeenCalled();
    expect(ingestStore.ingestMessage).not.toHaveBeenCalled();
  });

  it("returns 500 (not accept-everything) when the app secret is not configured", async () => {
    vi.stubEnv("WHATSAPP_APP_SECRET", "");
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await webhook(post(inboundTextPayload()))).status).toBe(500);
    expect(ingestStore.ingestMessage).not.toHaveBeenCalled();
  });

  it("stores a valid message for the right practice and schedules background processing after responding", async () => {
    const res = await webhook(post(inboundTextPayload()));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: { received: true, messages: 1, statuses: 0, duplicates: 0 } });
    expect(ingestStore.ingestMessage).toHaveBeenCalledWith("practice-1", expect.objectContaining({ messageId: "wamid.HBgLTEST1" }), expect.anything());
    // Not yet run: it is deferred until after the response is sent.
    expect(runPendingJobs).not.toHaveBeenCalled();
    expect(afterCallbacks).toHaveLength(1);
    await afterCallbacks[0]();
    expect(runPendingJobs).toHaveBeenCalledOnce();
  });

  it("acknowledges a duplicate delivery without scheduling work", async () => {
    ingestStore.ingestMessage.mockResolvedValue({ duplicate: true });
    const res = await webhook(post(inboundTextPayload()));
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ messages: 0, duplicates: 1 });
    expect(afterCallbacks).toHaveLength(0);
  });

  it("records delivery statuses without scheduling work", async () => {
    const res = await webhook(post(statusPayload()));
    expect((await res.json()).data).toMatchObject({ statuses: 1 });
    expect(afterCallbacks).toHaveLength(0);
  });

  it("returns 200 for unknown phone numbers so Meta does not retry, and stores nothing", async () => {
    ingestStore.findAccount.mockResolvedValue(null);
    expect((await webhook(post(inboundTextPayload()))).status).toBe(200);
    expect(ingestStore.ingestMessage).not.toHaveBeenCalled();
  });

  it("returns 500 when storage fails so Meta redelivers the event", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    ingestStore.ingestMessage.mockRejectedValue(new Error("db down"));
    const res = await webhook(post(inboundTextPayload()));
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("db down");
    expect(afterCallbacks).toHaveLength(0);
  });

  it("rejects signed non-JSON with 400 and oversized bodies with 413", async () => {
    expect((await webhook(post(null, {}, "not json"))).status).toBe(400);
    expect((await webhook(post({}, { "content-length": "5000000" }))).status).toBe(413);
  });

  it("a failure inside background processing never breaks the response", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    runPendingJobs.mockRejectedValueOnce(new Error("worker exploded"));
    expect((await webhook(post(inboundTextPayload()))).status).toBe(200);
    await expect(afterCallbacks[0]()).resolves.toBeUndefined();
  });
});

describe("cron routes", () => {
  const call = (h: (r: Request) => Promise<Response>, auth?: string) =>
    h(new Request("http://x/api/cron", { headers: auth ? { authorization: auth } : {} }));

  it("reject missing or wrong credentials", async () => {
    for (const h of [cronJobs, cronPurge]) {
      expect((await call(h)).status).toBe(401);
      expect((await call(h, "Bearer wrong")).status).toBe(401);
      expect((await call(h, "cron-secret")).status).toBe(401);
    }
    expect(runPendingJobs).not.toHaveBeenCalled();
  });
  it("refuse to run when CRON_SECRET is unset", async () => {
    vi.stubEnv("CRON_SECRET", "");
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await call(cronJobs, "Bearer ")).status).toBe(500);
  });
  it("run the job sweep and purge with the right secret", async () => {
    expect((await call(cronJobs, "Bearer cron-secret")).status).toBe(200);
    expect(runPendingJobs).toHaveBeenCalledOnce();
    const purge = await call(cronPurge, "Bearer cron-secret");
    expect(purge.status).toBe(200);
    // The sweep now also clears abandoned uploads and queued files.
    expect((await purge.json()).data.storage).toEqual({ abandonedUploads: 0, filesRemoved: 0, filesFailed: 0 });
  });
});

describe("POST /api/onboarding/whatsapp", () => {
  const creds = { phoneNumberId: "109876543210987", accessToken: "EAAG" + "x".repeat(40) };
  const req = (b: unknown) => new Request("http://x", { method: "POST", body: JSON.stringify(b) });

  it("requires the integrations.manage permission", async () => {
    requirePracticeContext.mockRejectedValue(new UnauthorizedStub());
    await connect(req(creds));
    expect(requirePracticeContext).toHaveBeenCalledWith({ permission: "integrations.manage" });
  });

  it("validates input", async () => {
    expect((await connect(req({ phoneNumberId: "abc", accessToken: "short" }))).status).toBe(422);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("in mock mode saves as pending, encrypts the token, and says it is not verified", async () => {
    const res = await connect(req(creds));
    expect(res.status).toBe(201);
    expect((await res.json()).data).toMatchObject({ status: "pending", mode: "mock", verified: false });
    const saved = upsert.mock.calls[0][0] as Record<string, unknown>;
    expect(saved).toMatchObject({ practice_id: "practice-1", phone_number_id: creds.phoneNumberId, status: "pending" });
    expect(saved.access_token_encrypted).toMatch(/^v1:/);
    expect(JSON.stringify(saved)).not.toContain(creds.accessToken);
    // Manual connections must not touch columns from the embedded-signup migration.
    expect(saved).not.toHaveProperty("connected_via");
    expect(saved).not.toHaveProperty("registration_pin_encrypted");
  });

  it("never returns the token", async () => {
    expect(JSON.stringify(await (await connect(req(creds))).json())).not.toContain(creds.accessToken);
  });

  it("refuses a number that is already connected to another practice", async () => {
    accountRow = { practice_id: "someone-else" };
    expect((await connect(req(creds))).status).toBe(409);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("allows re-connecting the practice's own number", async () => {
    accountRow = { practice_id: "practice-1" };
    expect((await connect(req(creds))).status).toBe(201);
  });

  it("in live mode saves as connected only after Meta accepts the credentials", async () => {
    vi.stubEnv("WHATSAPP_MODE", "live");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ display_phone_number: "+1 555 000 1111" }), { status: 200 })));
    const res = await connect(req(creds));
    expect((await res.json()).data).toMatchObject({ status: "connected", verified: true, displayPhoneNumber: "+1 555 000 1111" });
    vi.unstubAllGlobals();
  });

  it("in live mode rejects credentials Meta refuses, saving nothing", async () => {
    vi.stubEnv("WHATSAPP_MODE", "live");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { code: 190, message: "Token expired" } }), { status: 401 })));
    const res = await connect(req(creds));
    expect(res.status).toBe(422);
    expect(upsert).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("in live mode returns 502 when Meta is unreachable", async () => {
    vi.stubEnv("WHATSAPP_MODE", "live");
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    expect((await connect(req(creds))).status).toBe(502);
    vi.unstubAllGlobals();
  });
});

describe("POST /api/conversations/[id]/reply", () => {
  const ID = "3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b";
  const call = (id: string, body: unknown) => reply(new Request("http://x", { method: "POST", body: JSON.stringify(body) }), { params: Promise.resolve({ id }) } as never);
  const sessionWith = (conv: unknown) => {
    const q: Record<string, unknown> = {};
    q.select = () => q; q.eq = () => q;
    q.maybeSingle = () => {
      const result = Promise.resolve({ data: conv, error: null }) as Promise<unknown> & { overrideTypes?: () => unknown };
      result.overrideTypes = () => result;
      return result;
    };
    requirePracticeContext.mockResolvedValue({ ...session, supabase: { from: () => q } });
  };
  const open = () => ({ id: ID, last_inbound_at: new Date(Date.now() - 3600_000).toISOString(), patients: { opted_out: false } });

  it("queues, delivers immediately and reports the outcome (flagging simulated sends)", async () => {
    sessionWith(open());
    queueStaffMessage.mockResolvedValue({ messageId: "msg1", jobId: "job9" });
    const res = await call(ID, { body: "See you Friday!" });
    expect(res.status).toBe(201);
    expect((await res.json()).data).toEqual({ messageId: "msg1", status: "sent", error: null, simulated: true });
    expect(queueStaffMessage).toHaveBeenCalledWith(expect.anything(), { practiceId: "practice-1", conversationId: ID, body: "See you Friday!", userId: "user-1" });
    expect(runPendingJobs).toHaveBeenCalledWith({ jobId: "job9", limit: 1 });
  });

  it("returns 404 for conversations outside the user's practice (RLS returns nothing)", async () => {
    sessionWith(null);
    expect((await call(ID, { body: "hi" })).status).toBe(404);
    expect(queueStaffMessage).not.toHaveBeenCalled();
  });

  it("returns 404 for a malformed id without touching the database", async () => {
    expect((await call("not-a-uuid", { body: "hi" })).status).toBe(404);
  });

  it("returns 409 when the 24-hour window has closed, and queues nothing", async () => {
    sessionWith({ ...open(), last_inbound_at: new Date(Date.now() - 30 * 3600_000).toISOString() });
    const res = await call(ID, { body: "hi" });
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("window_closed");
    expect(queueStaffMessage).not.toHaveBeenCalled();
  });

  it("returns 409 for opted-out patients", async () => {
    sessionWith({ ...open(), patients: { opted_out: true } });
    expect((await call(ID, { body: "hi" })).status).toBe(409);
    expect(queueStaffMessage).not.toHaveBeenCalled();
  });

  it("validates the message body", async () => {
    sessionWith(open());
    expect((await call(ID, { body: "   " })).status).toBe(422);
    expect((await call(ID, { body: "x".repeat(4097) })).status).toBe(422);
    expect((await call(ID, {})).status).toBe(422);
  });

  it("reports a failed send honestly", async () => {
    sessionWith(open());
    queueStaffMessage.mockResolvedValue({ messageId: "msg1", jobId: "job9" });
    messageRow = { id: "msg1", status: "failed", error: "WhatsApp is not connected for this practice", wa_message_id: null };
    expect((await (await call(ID, { body: "hi" })).json()).data).toMatchObject({ status: "failed", error: expect.stringMatching(/not connected/), simulated: false });
  });
});
