import { beforeEach, describe, expect, it, vi } from "vitest";
import { roleHasPermission, type Permission, type Role } from "@/lib/auth/permissions";
import { ApiError } from "@/lib/api/errors";

/**
 * Inbox API routes with a scripted Supabase fake: authentication, permission checks, validation,
 * the practice always coming from the session, and the reply refusals per channel.
 */
const PRACTICE = "11111111-1111-4111-8111-111111111111";
const CONV = "22222222-2222-4222-8222-222222222222";
const USER = "33333333-3333-4333-8333-333333333333";
const OTHER = "44444444-4444-4444-8444-444444444444";
let role: Role = "receptionist";
let signedIn = true;

/** table -> response for select/update/insert chains; rpc name -> response */
let tables: Record<string, { data: unknown; error?: { code?: string; message: string } | null }> = {};
let rpcs: Record<string, { data: unknown; error?: { code?: string; message: string } | null }> = {};
const calls: { table: string; op: string; values?: unknown }[] = [];
const rpcCalls: { name: string; args: unknown }[] = [];

function chain(table: string) {
  let op = "select"; let values: unknown;
  const q: Record<string, unknown> = {};
  for (const m of ["select", "eq", "is", "in", "order", "limit", "lt", "not", "or", "range"]) q[m] = () => q;
  q.insert = (v: unknown) => { op = "insert"; values = v; return q; };
  q.update = (v: unknown) => { op = "update"; values = v; return q; };
  q.delete = () => { op = "delete"; return q; };
  const resolve = () => { calls.push({ table, op, values }); const r = tables[table] ?? { data: null }; return { data: r.data, error: r.error ?? null }; };
  q.maybeSingle = () => { const p = Promise.resolve(resolve()) as Promise<unknown> & { overrideTypes?: () => unknown }; p.overrideTypes = () => p; return p; };
  q.single = async () => resolve();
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
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: () => ({
    from: (t: string) => chain(t === "messages" ? "admin_messages" : t === "email_accounts" ? "admin_email_accounts" : t),
  }),
}));
const queueStaffMessage = vi.fn(async () => ({ messageId: "msg-1", jobId: "job-1" }));
const queueMarketingMessage = vi.fn(async () => ({ messageId: "msg-m", jobId: "job-m" }));
vi.mock("@/lib/database/messaging", () => ({
  queueStaffMessage: (...a: unknown[]) => (queueStaffMessage as (...x: unknown[]) => unknown)(...a),
  queueMarketingMessage: (...a: unknown[]) => (queueMarketingMessage as (...x: unknown[]) => unknown)(...a),
}));
vi.mock("@/lib/jobs/run", () => ({ runPendingJobs: vi.fn(async () => ({ ran: 1 })) }));
const getEmailAccount = vi.fn();
vi.mock("@/lib/database/inbox", () => ({
  listConversations: vi.fn(async () => [{ id: CONV }]), getConversationDetail: vi.fn(async () => ({ id: CONV })), listTemplates: vi.fn(async () => []),
  getEmailAccount: (...a: unknown[]) => getEmailAccount(...a),
}));

import { GET as getInbox } from "@/app/api/inbox/route";
import { GET as getConversation } from "@/app/api/conversations/[id]/route";
import { POST as assign } from "@/app/api/conversations/[id]/assign/route";
import { POST as addNote } from "@/app/api/conversations/[id]/notes/route";
import { POST as setStatus } from "@/app/api/conversations/[id]/status/route";
import { POST as reply } from "@/app/api/conversations/[id]/reply/route";
import { POST as resolveSuggestion } from "@/app/api/suggestions/[id]/resolve/route";
import { POST as createTemplate, GET as listTemplatesRoute } from "@/app/api/templates/route";
import { PATCH as patchTemplate, DELETE as deleteTemplate } from "@/app/api/templates/[id]/route";
import { PUT as putEmailAccount } from "@/app/api/email-account/route";
import { POST as verifyEmail } from "@/app/api/email-account/verify/route";

const json = (body: unknown) => new Request("http://x/api", { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
const params = (id: string) => ({ params: Promise.resolve({ id }) });
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const P = (id: string) => params(id) as any;

beforeEach(() => {
  role = "receptionist"; signedIn = true; tables = {}; rpcs = {}; calls.length = 0; rpcCalls.length = 0; queueStaffMessage.mockClear(); queueMarketingMessage.mockClear();
  getEmailAccount.mockResolvedValue({ fromEmail: "reception@elm.example" });
  requirePracticeContext.mockReset();
  requirePracticeContext.mockImplementation(async (opts?: { permission?: Permission | Permission[] }) => {
    if (!signedIn) throw new ApiError(401, "unauthorized", "Authentication required");
    const needed = opts?.permission === undefined ? [] : [opts.permission].flat();
    if (needed.some((p) => !roleHasPermission(role, p))) throw new ApiError(403, "forbidden", "Your role cannot perform this action");
    return { supabase, practiceId: PRACTICE, organisationId: "org", role, user: { id: USER } };
  });
});

describe("authentication and permissions", () => {
  it("signed-out callers get 401 on every route", async () => {
    signedIn = false;
    const res = [
      await getInbox(new Request("http://x/api/inbox")), await getConversation(new Request("http://x"), P(CONV)), await assign(json({ userId: null }), P(CONV)),
      await addNote(json({ body: "x" }), P(CONV)), await setStatus(json({ status: "closed" }), P(CONV)), await reply(json({ body: "x" }), P(CONV)),
      await resolveSuggestion(json({ status: "used" }), P(CONV)), await createTemplate(json({})), await putEmailAccount(new Request("http://x", { method: "PUT", body: "{}" })), await verifyEmail(),
    ];
    for (const r of res) expect(r.status).toBe(401);
  });

  it("the permission each route asks for matches the matrix", async () => {
    await getInbox(new Request("http://x/api/inbox"));
    await assign(json({ userId: null }), P(CONV));
    await addNote(json({ body: "x" }), P(CONV));
    await reply(json({ body: "x" }), P(CONV));
    await createTemplate(json({ name: "A", body: "B" }));
    await verifyEmail();
    const asked = requirePracticeContext.mock.calls.map((c) => (c[0] as { permission: string }).permission);
    expect(asked).toEqual(["conversations.view", "conversations.manage", "conversations.reply", "conversations.reply", "templates.manage", "integrations.manage"]);
  });

  it("a dentist can read but not reply, assign or write notes; admin staff cannot reply or assign", async () => {
    role = "dentist";
    expect((await getInbox(new Request("http://x/api/inbox"))).status).toBe(200);
    expect((await reply(json({ body: "hi" }), P(CONV))).status).toBe(403);
    expect((await assign(json({ userId: null }), P(CONV))).status).toBe(403);
    expect((await addNote(json({ body: "hi" }), P(CONV))).status).toBe(403);
    role = "admin_staff";
    expect((await reply(json({ body: "hi" }), P(CONV))).status).toBe(403);
    expect((await setStatus(json({ status: "closed" }), P(CONV))).status).toBe(403);
  });

  it("only managers and owners manage templates and the email account; receptionists may list templates", async () => {
    expect((await listTemplatesRoute(new Request("http://x/api/templates"))).status).toBe(200);
    for (const r of [await createTemplate(json({ name: "A", body: "B" })), await patchTemplate(json({ body: "x" }), P(CONV)), await deleteTemplate(new Request("http://x"), P(CONV)),
      await putEmailAccount(new Request("http://x", { method: "PUT", body: JSON.stringify({ fromName: "E", fromEmail: "a@b.co" }) })), await verifyEmail()]) expect(r.status).toBe(403);
    role = "practice_manager";
    tables.message_templates = { data: { id: "t1" } };
    expect((await createTemplate(json({ name: "A", body: "B" }))).status).toBe(201);
  });
});

describe("input handling", () => {
  it("malformed ids are 404; bodies are validated", async () => {
    expect((await getConversation(new Request("http://x"), P("nope"))).status).toBe(404);
    expect((await assign(json({ userId: "nope" }), P(CONV))).status).toBe(422);
    expect((await addNote(json({ body: "   " }), P(CONV))).status).toBe(422);
    expect((await setStatus(json({ status: "archived" }), P(CONV))).status).toBe(422);
    expect((await resolveSuggestion(json({ status: "sent" }), P(CONV))).status).toBe(422);
    role = "practice_manager";
    expect((await createTemplate(json({ name: "", body: "x" }))).status).toBe(422);
    expect((await createTemplate(json({ name: "A", body: "Hi {{surname}}" }))).status).toBe(422);
  });

  it("the practice is always taken from the session, never from the body", async () => {
    role = "practice_manager";
    tables.message_templates = { data: { id: "t1" } };
    await createTemplate(json({ name: "A", body: "B", practice_id: OTHER, practiceId: OTHER }));
    const inserted = calls.find((c) => c.table === "message_templates" && c.op === "insert")!.values as Record<string, unknown>;
    expect(inserted.practice_id).toBe(PRACTICE);
    tables.conversations = { data: { id: CONV } };
    tables.conversation_notes = { data: { id: "n1", body: "x", created_at: "now" } };
    await addNote(json({ body: "Called", practice_id: OTHER }), P(CONV));
    expect((calls.find((c) => c.table === "conversation_notes")!.values as Record<string, unknown>).practice_id).toBe(PRACTICE);
  });

  it("maps database refusals: assign outside the practice, missing conversation, duplicate template, suggestion already resolved", async () => {
    rpcs.assign_conversation = { data: null, error: { code: "23514", message: "no access" } };
    expect((await assign(json({ userId: OTHER }), P(CONV))).status).toBe(422);
    rpcs.assign_conversation = { data: null, error: { code: "42501", message: "no permission" } };
    expect((await assign(json({ userId: OTHER }), P(CONV))).status).toBe(404);
    rpcs.resolve_message_suggestion = { data: null, error: { code: "42501", message: "suggestion not found or no permission" } };
    expect((await resolveSuggestion(json({ status: "used" }), P(CONV))).status).toBe(404);
    tables.conversations = { data: null };
    expect((await addNote(json({ body: "x" }), P(CONV))).status).toBe(404);
    expect((await setStatus(json({ status: "closed" }), P(CONV))).status).toBe(404);
    role = "practice_manager";
    tables.message_templates = { data: null, error: { code: "23505", message: "dup" } };
    expect((await createTemplate(json({ name: "A", body: "B" }))).status).toBe(409);
  });
});

describe("reply: WhatsApp (unchanged rules)", () => {
  it("refuses opted-out patients and a closed 24-hour window before anything is queued", async () => {
    tables.conversations = { data: { id: CONV, channel: "whatsapp", last_inbound_at: new Date().toISOString(), patients: { opted_out: true } } };
    expect((await reply(json({ body: "Hi" }), P(CONV))).status).toBe(409);
    tables.conversations = { data: { id: CONV, channel: "whatsapp", last_inbound_at: new Date(Date.now() - 48 * 3600_000).toISOString(), patients: { opted_out: false } } };
    const res = await reply(json({ body: "Hi" }), P(CONV));
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("window_closed");
    expect(queueStaffMessage).not.toHaveBeenCalled();
  });
  it("queues a reply inside the window", async () => {
    tables.conversations = { data: { id: CONV, last_inbound_at: new Date().toISOString(), patients: { opted_out: false } } };   // channel omitted: defaults to WhatsApp
    tables.admin_messages = { data: { id: "msg-1", status: "sent", error: null, wa_message_id: "wamid.MOCK.1", email_message_id: null } };
    const res = await reply(json({ body: "Hi" }), P(CONV));
    expect(res.status).toBe(201);
    expect((await res.json()).data).toMatchObject({ messageId: "msg-1", simulated: true });
    expect(queueStaffMessage).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ practiceId: PRACTICE, conversationId: CONV, body: "Hi" }));
  });
});

describe("reply: email", () => {
  const emailConv = { data: { id: CONV, channel: "email", patient_id: OTHER, last_inbound_at: null, patients: { opted_out: false } } };
  const ready = () => {
    tables.conversations = emailConv;
    tables.email_accounts = { data: { domain_status: "verified", status: "connected" } };
    tables.patient_contacts = { data: [{ id: "c1" }] };
    rpcs.consent_status = { data: "granted" };
    tables.admin_messages = { data: { id: "msg-1", status: "sent", error: null, wa_message_id: null, email_message_id: "mock-email-1" } };
  };
  const code = async (r: Response) => (await r.json()).error?.code;

  it("sends when the account is verified, an address is on file and the patient has not withdrawn", async () => {
    ready();
    const res = await reply(json({ body: "Thanks for getting in touch." }), P(CONV));
    expect(res.status).toBe(201);
    expect((await res.json()).data.simulated).toBe(true);
    expect(queueStaffMessage).toHaveBeenCalled();
  });
  it("does not apply the WhatsApp 24-hour window to email", async () => {
    ready();
    tables.conversations = { data: { ...emailConv.data, last_inbound_at: new Date(Date.now() - 400 * 3600_000).toISOString() } };
    expect((await reply(json({ body: "Hi" }), P(CONV))).status).toBe(201);
  });
  it.each([
    ["no email account", () => { tables.email_accounts = { data: null }; }, "email_not_configured"],
    ["an unverified sending domain", () => { tables.email_accounts = { data: { domain_status: "pending", status: "pending" } }; }, "email_not_verified"],
    ["no valid email address", () => { tables.patient_contacts = { data: [] }; }, "no_valid_email"],
    ["a spam complaint / withdrawn service email", () => { rpcs.consent_status = { data: "withdrawn" }; }, "opted_out"],
  ])("refuses with %s, and queues nothing", async (_label, setup, expected) => {
    ready(); (setup as () => void)();
    const res = await reply(json({ body: "Hi" }), P(CONV));
    expect(res.status).toBe(409);
    expect(await code(res)).toBe(expected);
    expect(queueStaffMessage).not.toHaveBeenCalled();
  });
  it("blocks marketing templates without consent, and templates for the wrong channel", async () => {
    ready();
    tables.message_templates = { data: { category: "marketing", channel: "any", is_active: true } };
    const res = await reply(json({ body: "Offer!", templateId: OTHER }), P(CONV));
    expect(res.status).toBe(422);
    expect(await code(res)).toBe("marketing_blocked");
    tables.message_templates = { data: { category: "administrative", channel: "whatsapp", is_active: true } };
    expect((await reply(json({ body: "Hi", templateId: OTHER }), P(CONV))).status).toBe(422);
    tables.message_templates = { data: { category: "administrative", channel: "any", is_active: false } };
    expect((await reply(json({ body: "Hi", templateId: OTHER }), P(CONV))).status).toBe(422);
    tables.message_templates = { data: { category: "administrative", channel: "email", is_active: true } };
    expect((await reply(json({ body: "Hi", templateId: OTHER }), P(CONV))).status).toBe(201);
    expect(queueStaffMessage).toHaveBeenCalledTimes(1);
    void res;
  });
  it("sends a marketing template only when can_contact allows it, through the marketing queue", async () => {
    ready();
    tables.message_templates = { data: { category: "marketing", channel: "any", is_active: true } };
    rpcs.can_contact = { data: { allowed: false, reason: "consent_withdrawn" } };
    let res = await reply(json({ body: "Offer", templateId: OTHER }), P(CONV));
    expect(res.status).toBe(409);
    expect(await code(res)).toBe("opted_out");
    rpcs.can_contact = { data: { allowed: false, reason: "no_contact" } };
    expect((await reply(json({ body: "Offer", templateId: OTHER }), P(CONV))).status).toBe(422);
    expect(queueMarketingMessage).not.toHaveBeenCalled();
    rpcs.can_contact = { data: { allowed: true, reason: null } };
    res = await reply(json({ body: "Offer", templateId: OTHER }), P(CONV));
    expect(res.status).toBe(201);
    expect(queueMarketingMessage).toHaveBeenCalledTimes(1);
    expect(queueStaffMessage).not.toHaveBeenCalled();
    expect(rpcCalls).toContainEqual({ name: "can_contact", args: { p_patient_id: OTHER, p_channel: "email", p_purpose: "marketing" } });
  });
  it("marks an approved suggestion as used (best effort)", async () => {
    ready();
    await reply(json({ body: "Hi", suggestionId: OTHER }), P(CONV));
    expect(rpcCalls).toContainEqual({ name: "resolve_message_suggestion", args: { p_id: OTHER, p_status: "used" } });
  });
});

describe("email account", () => {
  it("verification records the provider's answer through the server and reports unverified domains", async () => {
    role = "practice_manager";
    tables.admin_email_accounts = { data: null };
    const ok = await verifyEmail();                                // mock provider: verified
    expect(ok.status).toBe(200);
    const update = calls.find((c) => c.table === "admin_email_accounts" && c.op === "update")!.values as Record<string, unknown>;
    expect(update).toMatchObject({ domain_status: "verified", status: "connected", last_error: null });
    getEmailAccount.mockResolvedValue(null);
    expect((await verifyEmail()).status).toBe(404);
  });
  it("saving ignores server-owned fields and validates addresses", async () => {
    role = "practice_manager";
    tables.email_accounts = { data: null };
    const put = (b: unknown) => putEmailAccount(new Request("http://x", { method: "PUT", body: JSON.stringify(b), headers: { "Content-Type": "application/json" } }));
    expect((await put({ fromName: "Elm", fromEmail: "nope" })).status).toBe(422);
    expect((await put({ fromName: "Elm", fromEmail: "reception@elm.example", domainStatus: "verified", status: "connected", inbound_token: "x", practice_id: OTHER })).status).toBe(201);
    const inserted = calls.find((c) => c.table === "email_accounts" && c.op === "insert")!.values as Record<string, unknown>;
    expect(Object.keys(inserted).sort()).toEqual(["from_email", "from_name", "practice_id", "reply_to"]);
    expect(inserted.practice_id).toBe(PRACTICE);
  });
});
