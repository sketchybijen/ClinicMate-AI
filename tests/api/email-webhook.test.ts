import { beforeEach, describe, expect, it, vi } from "vitest";
import { signSvix } from "@/lib/email/inbound";

const SECRET = "whsec_" + Buffer.from("webhook-secret-for-tests-0123").toString("base64");
const TOKEN = "0123456789abcdef0123456789abcdef";
const PRACTICE = "11111111-1111-4111-8111-111111111111";

const after = vi.fn((fn: () => unknown) => { void fn(); });
vi.mock("next/server", async (orig) => ({ ...(await orig<typeof import("next/server")>()), after: (fn: () => unknown) => after(fn) }));
vi.mock("server-only", () => ({}));

let accounts: unknown[] = [{ practice_id: PRACTICE }];
let message: unknown = { practice_id: PRACTICE };
let rpcResult: { data: unknown; error: { code?: string; message: string } | null } = { data: { duplicate: false, job_id: "j1" }, error: null };
const rpc = vi.fn(async () => rpcResult);
const lookups: { table: string; filter?: unknown }[] = [];
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: () => ({
    rpc: (...a: unknown[]) => (rpc as (...x: unknown[]) => unknown)(...a),
    from: (table: string) => {
      const q: Record<string, unknown> = {};
      for (const m of ["select", "eq", "in", "limit"]) q[m] = (...args: unknown[]) => { if (m === "in") lookups.push({ table, filter: args }); return q; };
      q.maybeSingle = async () => ({ data: message, error: null });
      q.then = (res: (v: unknown) => unknown) => res({ data: accounts, error: null });
      return q;
    },
  }),
}));
const runPendingJobs = vi.fn(async () => ({ ran: 0 }));
vi.mock("@/lib/jobs/run", () => ({ runPendingJobs: (...a: unknown[]) => (runPendingJobs as (...x: unknown[]) => unknown)(...a) }));

import { POST } from "@/app/api/webhooks/email/route";

function signed(body: unknown, over: { id?: string; ts?: string; secret?: string } = {}) {
  const raw = JSON.stringify(body);
  const id = over.id ?? "msg_abc"; const ts = over.ts ?? String(Math.floor(Date.now() / 1000));
  return new Request("http://x/api/webhooks/email", { method: "POST", body: raw, headers: { "svix-id": id, "svix-timestamp": ts, "svix-signature": signSvix(raw, id, ts, over.secret ?? SECRET) } });
}
const received = (over: Record<string, unknown> = {}) => ({ type: "email.received", data: { from: "Pat Synthetic <pat@example.com>", to: [`${TOKEN}@in.example.com`], subject: "Question", message_id: "<m1@x>", text: "Hello", ...over } });

beforeEach(() => {
  vi.stubEnv("EMAIL_WEBHOOK_SECRET", SECRET);
  accounts = [{ practice_id: PRACTICE }]; message = { practice_id: PRACTICE }; rpcResult = { data: { duplicate: false, job_id: "j1" }, error: null };
  rpc.mockClear(); after.mockClear(); runPendingJobs.mockClear(); lookups.length = 0;
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("POST /api/webhooks/email", () => {
  it("refuses unsigned, wrongly signed and replayed requests, and an unconfigured server", async () => {
    expect((await POST(new Request("http://x", { method: "POST", body: "{}" }))).status).toBe(401);
    expect((await POST(signed(received(), { secret: "whsec_" + Buffer.from("other").toString("base64") }))).status).toBe(401);
    expect((await POST(signed(received(), { ts: String(Math.floor(Date.now() / 1000) - 3600) }))).status).toBe(401);
    expect(rpc).not.toHaveBeenCalled();
    vi.stubEnv("EMAIL_WEBHOOK_SECRET", "");
    expect((await POST(signed(received()))).status).toBe(500);
  });

  it("rejects non-JSON bodies and oversized payloads", async () => {
    const raw = "{not json";
    const ts = String(Math.floor(Date.now() / 1000));
    const bad = new Request("http://x", { method: "POST", body: raw, headers: { "svix-id": "m", "svix-timestamp": ts, "svix-signature": signSvix(raw, "m", ts, SECRET) } });
    expect((await POST(bad)).status).toBe(400);
    const big = new Request("http://x", { method: "POST", body: "{}", headers: { "content-length": "3000000" } });
    expect((await POST(big)).status).toBe(413);
  });

  it("routes inbound mail by the recipient token ONLY and stores it through the ingest function, then processes jobs", async () => {
    const res = await POST(signed(received({ practice_id: "someone-elses", practiceId: "someone-elses" })));
    expect(res.status).toBe(200);
    expect(lookups[0]).toEqual({ table: "email_accounts", filter: ["inbound_token", [TOKEN]] });
    expect(rpc).toHaveBeenCalledWith("ingest_inbound_email", expect.objectContaining({
      p_practice_id: PRACTICE, p_event_id: "recv:msg_abc", p_from_email: "pat@example.com", p_from_name: "Pat Synthetic", p_message_id: "<m1@x>", p_body: "Hello",
    }));
    expect(JSON.stringify((rpc.mock.calls[0] as unknown[])[1])).not.toContain("someone-elses");
    expect(after).toHaveBeenCalled();
    await Promise.resolve();
    expect(runPendingJobs).toHaveBeenCalled();
  });

  it("never copies the message body into the event log", async () => {
    await POST(signed(received({ text: "Private: my crown hurts" })));
    const args = (rpc.mock.calls[0] as unknown[])[1] as { p_payload: Record<string, unknown> };
    expect(JSON.stringify(args.p_payload)).not.toMatch(/crown/);
  });

  it("discards mail that is not addressed to any practice, and acknowledges it", async () => {
    accounts = [];
    const res = await POST(signed(received()));
    expect(res.status).toBe(200);
    expect((await res.json()).data.routed).toBe(false);
    const noToken = await POST(signed(received({ to: ["reception@example.com"] })));
    expect(noToken.status).toBe(200);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("acknowledges duplicates without running jobs; malformed mail is rejected quietly; database failures ask for a retry", async () => {
    rpcResult = { data: { duplicate: true }, error: null };
    expect((await (await POST(signed(received()))).json()).data.duplicate).toBe(true);
    expect(after).not.toHaveBeenCalled();
    rpcResult = { data: null, error: { code: "22023", message: "invalid sender address" } };
    expect((await POST(signed(received()))).status).toBe(200);
    rpcResult = { data: null, error: { code: "XX000", message: "db down" } };
    expect((await POST(signed(received()))).status).toBe(500);
  });

  it("ignores unknown event types and malformed received events", async () => {
    expect((await (await POST(signed({ type: "email.opened", data: { email_id: "x" } }))).json()).data.ignored).toBe(true);
    expect((await (await POST(signed({ type: "email.received", data: { from: "nope" } }))).json()).data.ignored).toBe(true);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("records delivery outcomes against the practice of the message they belong to", async () => {
    rpcResult = { data: { updated: 1 }, error: null };
    const res = await POST(signed({ type: "email.bounced", data: { email_id: "em_9", to: ["pat@example.com"], bounce: { message: "mailbox full" } } }));
    expect(res.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("record_email_status", { p_practice_id: PRACTICE, p_email_message_id: "em_9", p_status: "bounced", p_recipient: "pat@example.com", p_error: "mailbox full", p_payload: { status: "bounced" } });
    message = null;
    rpc.mockClear();
    expect((await (await POST(signed({ type: "email.delivered", data: { email_id: "unknown", to: ["a@b.co"] } }))).json()).data.matched).toBe(false);
    expect(rpc).not.toHaveBeenCalled();
  });
});
