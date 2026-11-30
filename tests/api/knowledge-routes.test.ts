import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { roleHasPermission, type Permission } from "@/lib/auth/permissions";
import { ApiError } from "@/lib/api/errors";
import { _resetRateLimits } from "@/lib/api/rate-limit";

// ---- a fake Supabase client that records every call -------------------------------------------
interface Rec { table: string; op: "select" | "insert" | "update" | "delete"; values?: unknown; filters: Record<string, unknown> }
const recs: Rec[] = [];
let respond: (r: Rec) => { data: unknown; error: null | { code?: string; message: string } } = () => ({ data: null, error: null });
const rpc = vi.fn(async (..._a: unknown[]) => ({ data: { services: 1 } as unknown, error: null as null | { code?: string; message: string } }));

function chain(table: string) {
  const rec: Rec = { table, op: "select", filters: {} };
  recs.push(rec);
  const q: Record<string, unknown> = {};
  q.select = () => q;
  q.order = () => q;
  q.insert = (v: unknown) => { rec.op = "insert"; rec.values = v; return q; };
  q.update = (v: unknown) => { rec.op = "update"; rec.values = v; return q; };
  q.delete = () => { rec.op = "delete"; return q; };
  q.eq = (k: string, v: unknown) => { rec.filters[k] = v; return q; };
  q.single = async () => respond(rec);
  q.maybeSingle = async () => respond(rec);
  q.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(respond(rec)).then(res, rej);
  return q;
}

const session = { role: "organisation_owner", practiceId: "practice-1", user: { id: "user-1" }, supabase: { from: chain, rpc: (...a: unknown[]) => rpc(...a) } };
const requirePracticeContext = vi.fn();
vi.mock("@/lib/api/auth", () => ({ requirePracticeContext: (...a: unknown[]) => requirePracticeContext(...a) }));

const loadKnowledgeState = vi.fn();
vi.mock("@/lib/knowledge/state", () => ({ loadKnowledgeState: (...a: unknown[]) => loadKnowledgeState(...a) }));

const runTestTurn = vi.fn(async (..._a: unknown[]) => ({ reply: "ok", saved: false }));
vi.mock("@/lib/knowledge/test-turn", () => ({ runTestTurn: (...a: unknown[]) => runTestTurn(...a) }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => ({ marker: "admin" }) }));
vi.mock("@/lib/database/ai", () => ({ createReceptionistStore: () => ({ marker: "store" }) }));

import { GET as listServices, POST as createService } from "@/app/api/services/route";
import { PATCH as patchService, DELETE as deleteService } from "@/app/api/services/[id]/route";
import { POST as createFaq } from "@/app/api/faqs/route";
import { PATCH as patchFaq } from "@/app/api/faqs/[id]/route";
import { POST as createEntry } from "@/app/api/knowledge/entries/route";
import { PATCH as patchEntry, DELETE as deleteEntry } from "@/app/api/knowledge/entries/[id]/route";
import { GET as getKnowledge } from "@/app/api/knowledge/route";
import { PATCH as patchBusiness } from "@/app/api/knowledge/business/route";
import { POST as publish } from "@/app/api/knowledge/publish/route";
import { POST as discard } from "@/app/api/knowledge/discard/route";
import { POST as testAi } from "@/app/api/knowledge/test/route";

const ID = "3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b";
const json = (body: unknown) => new Request("http://x/api", { method: "POST", body: JSON.stringify(body) });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) }) as never;

beforeEach(() => {
  recs.length = 0; respond = () => ({ data: null, error: null });
  rpc.mockReset(); rpc.mockResolvedValue({ data: { services: 1 }, error: null });
  loadKnowledgeState.mockReset(); runTestTurn.mockClear(); _resetRateLimits();
  requirePracticeContext.mockReset(); requirePracticeContext.mockResolvedValue(session);
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const row = (over: Record<string, unknown> = {}) => ({ id: ID, name: "Routine Check-up", price_cents: 5500, status: "published", draft: null, ...over });

describe("services, FAQs and custom information: tenancy and drafts", () => {
  it("lists rows with pending edits applied and flagged", async () => {
    respond = () => ({ data: [row({ draft: { price_cents: 5200 } }), row({ id: "b", status: "draft", name: "New" })], error: null });
    const res = await listServices();
    const data = (await res.json()).data;
    expect(data[0]).toMatchObject({ price_cents: 5200, hasPendingChanges: true, isNew: false });
    expect(data[0]).not.toHaveProperty("draft");
    expect(data[1]).toMatchObject({ isNew: true, hasPendingChanges: true });
    expect(recs[0].filters).toEqual({ practice_id: "practice-1" });
  });

  it("creates with the practice taken from the user's membership, never from the request body", async () => {
    respond = (r) => ({ data: row({ status: "draft", name: (r.values as Record<string, string>).name }), error: null });
    const res = await createService(json({ name: "Routine Check-up", priceCents: 5500, practice_id: "other-practice", status: "published", draft: { x: 1 } }));
    expect(res.status).toBe(201);
    const insert = recs.find((r) => r.op === "insert")!;
    expect(insert.values).toEqual({ practice_id: "practice-1", name: "Routine Check-up", price_cents: 5500 });
    expect((await res.json()).data).toMatchObject({ isNew: true });
  });

  it("validates input with field messages", async () => {
    const res = await createService(json({ name: "", priceCents: -1 }));
    expect(res.status).toBe(422);
    expect((await res.json()).error.details.map((d: { path: string }) => d.path).sort()).toEqual(["name", "priceCents"]);
    expect(recs).toHaveLength(0);
  });

  it("edits go to the DRAFT only: live columns are never written", async () => {
    respond = (r) => (r.op === "update" ? { data: row({ draft: (r.values as { draft: object }).draft }), error: null } : { data: { id: ID, draft: { name: "Earlier edit" } }, error: null });
    const res = await patchService(json({ priceCents: 5200 }), ctx(ID));
    expect(res.status).toBe(200);
    const update = recs.find((r) => r.op === "update")!;
    expect(Object.keys(update.values as object)).toEqual(["draft"]);                                 // only the draft column
    expect(update.values).toEqual({ draft: { name: "Earlier edit", price_cents: 5200 } });          // merged with the earlier pending edit
    expect(update.filters).toEqual({ id: ID, practice_id: "practice-1" });
  });

  it("returns 404 for a row outside the practice (RLS returns nothing) and for malformed ids", async () => {
    respond = () => ({ data: null, error: null });
    expect((await patchService(json({ priceCents: 1 }), ctx(ID))).status).toBe(404);
    expect((await patchService(json({ priceCents: 1 }), ctx("nope"))).status).toBe(404);
    expect((await deleteService(new Request("http://x", { method: "DELETE" }), ctx(ID))).status).toBe(404);
  });

  it("delete is scoped to the practice and takes effect immediately", async () => {
    respond = () => ({ data: [{ id: ID }], error: null });
    const res = await deleteService(new Request("http://x", { method: "DELETE" }), ctx(ID));
    expect(res.status).toBe(200);
    expect(recs[0]).toMatchObject({ op: "delete", filters: { id: ID, practice_id: "practice-1" } });
  });

  it("a receptionist can read but not write; signed-out users get 401", async () => {
    // Uses the real permission matrix: receptionists have knowledge.view but not knowledge.edit.
    requirePracticeContext.mockImplementation(async (opts?: { permission?: Permission | Permission[] }) => {
      const needed = opts?.permission === undefined ? [] : [opts.permission].flat();
      if (needed.some((p) => !roleHasPermission("receptionist", p))) throw new ApiError(403, "forbidden", "Your role cannot perform this action");
      return { ...session, role: "receptionist" };
    });
    respond = () => ({ data: [], error: null });
    expect((await listServices()).status).toBe(200);
    expect((await createService(json({ name: "x" }))).status).toBe(403);
    expect((await patchFaq(json({ answer: "x" }), ctx(ID))).status).toBe(403);
    expect((await deleteEntry(new Request("http://x", { method: "DELETE" }), ctx(ID))).status).toBe(403);
    requirePracticeContext.mockRejectedValue(new ApiError(401, "unauthorized", "Authentication required"));
    expect((await listServices()).status).toBe(401);
  });

  it("FAQs and custom information behave the same way", async () => {
    respond = (r) => ({ data: { id: ID, status: "draft", draft: null, ...(r.values as object) }, error: null });
    const faq = await createFaq(json({ question: "Walk-ins?", answer: "Yes", keywords: "drop in" }));
    expect(faq.status).toBe(201);
    expect(recs.find((r) => r.table === "faqs" && r.op === "insert")!.values).toEqual({ practice_id: "practice-1", question: "Walk-ins?", answer: "Yes", keywords: "drop in" });
    const entry = await createEntry(json({ kind: "promotion", title: "Offer", body: "10% off", expiresOn: "2026-08-31" }));
    expect(entry.status).toBe(201);
    expect(recs.find((r) => r.table === "knowledge_entries" && r.op === "insert")!.values).toMatchObject({ kind: "promotion", expires_on: "2026-08-31" });
    respond = (r) => (r.op === "update" ? { data: { id: ID, status: "published", draft: (r.values as { draft: object }).draft }, error: null } : { data: { id: ID, draft: null }, error: null });
    expect((await patchEntry(json({ isActive: false }), ctx(ID))).status).toBe(200);
    expect(recs.filter((r) => r.table === "knowledge_entries" && r.op === "update").every((r) => Object.keys(r.values as object).join() === "draft")).toBe(true);
  });
});

describe("GET /api/knowledge", () => {
  it("returns everything, flags whether the user can edit, and includes publish checks", async () => {
    loadKnowledgeState.mockResolvedValue({
      business: { name: "Elm Street Dental" }, policies: {}, services: [], faqs: [], entries: [],
      publish: { version: 2, publishedAt: "2026-06-01T00:00:00Z", lastUpdatedAt: null, pending: { total: 0 } },
      effective: { business: { name: "", address_line1: "1 High St", city: "Leeds", postcode: "LS1 4AB", phone: null, email: null, website: null, opening_hours: {} }, services: [], faqs: [], entries: [] },
    });
    const res = await getKnowledge();
    const d = (await res.json()).data;
    expect(d.canEdit).toBe(true);
    expect(d.validation.canPublish).toBe(false);                      // practice name is empty
    expect(d.validation.errors[0]).toMatchObject({ section: "business", label: "Practice name" });
    expect(d).not.toHaveProperty("effective");
  });
});

describe("PATCH /api/knowledge/business", () => {
  it("saves business details and policies into the DRAFT only, merging with earlier edits", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ result: true })));
    respond = (r) => (r.op === "update" ? { data: null, error: null } : { data: { draft: { business: { name: "Earlier" }, policies: { refund_policy: "r" } } }, error: null });
    const res = await patchBusiness(new Request("http://x", { method: "PATCH", body: JSON.stringify({ business: { postcode: "ls1 4ab", parkingDirections: "Mill Lane" }, policies: { depositPolicy: "£10" } }) }));
    expect(res.status).toBe(200);
    const update = recs.find((r) => r.op === "update")!;
    expect(update.table).toBe("practice_settings");
    expect(update.values).toEqual({ draft: { business: { name: "Earlier", postcode: "LS1 4AB", parking_directions: "Mill Lane" }, policies: { refund_policy: "r", deposit_policy: "£10" } } });
    expect(recs.some((r) => r.table === "practices")).toBe(false);       // the live practice row is untouched
  });

  it("rejects a postcode that does not exist, and bad input, without saving", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ result: false })));
    const bad = await patchBusiness(new Request("http://x", { method: "PATCH", body: JSON.stringify({ business: { postcode: "ZZ99 9ZZ" } }) }));
    expect(bad.status).toBe(422);
    expect((await patchBusiness(new Request("http://x", { method: "PATCH", body: JSON.stringify({}) }))).status).toBe(422);
    expect(recs.some((r) => r.op === "update")).toBe(false);
  });
});

describe("POST /api/knowledge/publish and /discard", () => {
  const state = (pending: number, effective: object = {}) => ({
    publish: { pending: { total: pending } },
    effective: { business: { name: "Elm Street Dental", address_line1: "1 High St", city: "Leeds", postcode: "LS1 4AB", phone: null, email: null, website: null, opening_hours: { mon: { open: "09:00", close: "17:00" } } }, services: [], faqs: [], entries: [], ...effective },
  });

  it("refuses when there is nothing to publish", async () => {
    loadKnowledgeState.mockResolvedValue(state(0));
    expect((await publish()).status).toBe(409);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("blocks on validation errors with a readable list, and does not call the database", async () => {
    loadKnowledgeState.mockResolvedValue(state(2, { services: [{ id: "s1", name: "Lift", category: null, description: null, price_cents: -5, price_is_from: false, duration_minutes: null, additional_info: null, keywords: null, is_active: true, sort_order: 0 }] }));
    const res = await publish();
    expect(res.status).toBe(422);
    expect((await res.json()).error.details[0].message).toMatch(/Lift: Price cannot be negative/);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("publishes through the database function and returns warnings", async () => {
    loadKnowledgeState.mockResolvedValue(state(1));
    rpc.mockResolvedValue({ data: { services: 1, faqs: 0, entries: 0, version: 3 }, error: null });
    const res = await publish();
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ published: true, version: 3 });
    expect(rpc).toHaveBeenCalledWith("publish_knowledge", { p_practice_id: "practice-1" });
  });

  it("maps database rule violations to 422 (nothing published) and permission errors to 403", async () => {
    loadKnowledgeState.mockResolvedValue(state(1));
    rpc.mockResolvedValue({ data: null, error: { code: "23514", message: "violates check constraint" } });
    expect((await publish()).status).toBe(422);
    rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "only the owner" } });
    expect((await publish()).status).toBe(403);
  });

  it("publish needs knowledge.publish and discard needs knowledge.edit", async () => {
    loadKnowledgeState.mockResolvedValue(state(1));
    await publish(); await discard();
    expect(requirePracticeContext).toHaveBeenCalledWith({ permission: "knowledge.publish" });
    expect(requirePracticeContext).toHaveBeenCalledWith({ permission: "knowledge.edit" });
  });

  it("discard calls the database function for the caller's practice", async () => {
    rpc.mockResolvedValue({ data: { removed_services: 2 }, error: null });
    const res = await discard();
    expect((await res.json()).data).toMatchObject({ discarded: true, removed_services: 2 });
    expect(rpc).toHaveBeenCalledWith("discard_knowledge_drafts", { p_practice_id: "practice-1" });
  });
});

describe("POST /api/knowledge/test", () => {
  const body = (extra: object = {}) => json({ messages: [{ role: "user", content: "How much is a check-up?" }], ...extra });

  it("runs a test turn for the caller's practice, passing preview and messages through", async () => {
    const res = await testAi(body({ preview: true }));
    expect(res.status).toBe(200);
    expect(runTestTurn).toHaveBeenCalledWith(expect.objectContaining({ practiceId: "practice-1", preview: true, messages: [{ role: "user", content: "How much is a check-up?" }] }));
    expect((await res.json()).data.saved).toBe(false);
  });

  it("needs knowledge.edit, validates the request, and ignores any practice id sent", async () => {
    await testAi(body({ practiceId: "other", practice_id: "other" }));
    expect(requirePracticeContext).toHaveBeenCalledWith({ permission: "knowledge.edit" });
    expect(runTestTurn).toHaveBeenCalledWith(expect.objectContaining({ practiceId: "practice-1" }));
    expect((await testAi(json({ messages: [{ role: "assistant", content: "x" }] }))).status).toBe(422);
    expect((await testAi(json({}))).status).toBe(422);
  });

  it("is rate limited (a live AI call costs money)", async () => {
    for (let i = 0; i < 30; i++) expect((await testAi(body())).status).toBe(200);
    const res = await testAi(body());
    expect(res.status).toBe(429);
    expect((await res.json()).error.code).toBe("rate_limited");
  });

  it("requires sign-in", async () => {
    requirePracticeContext.mockRejectedValue(new ApiError(401, "unauthorized", "Authentication required"));
    expect((await testAi(body())).status).toBe(401);
    expect(runTestTurn).not.toHaveBeenCalled();
  });
});
