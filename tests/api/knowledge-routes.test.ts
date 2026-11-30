import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { roleHasPermission, type Permission, type Role } from "@/lib/auth/permissions";
import { ApiError } from "@/lib/api/errors";
import { _resetRateLimits } from "@/lib/api/rate-limit";

// ---- a fake Supabase client that records every call -------------------------------------------
interface Rec { table: string; op: "select" | "insert" | "update" | "delete"; values?: unknown; filters: Record<string, unknown> }
type DbResult = { data: unknown; error: null | { code?: string; message: string } };
const recs: Rec[] = [];
let respond: (r: Rec) => DbResult = () => ({ data: null, error: null });
const rpc = vi.fn(async (..._a: unknown[]): Promise<DbResult> => ({ data: { items: 1 }, error: null }));

function chain(table: string) {
  const rec: Rec = { table, op: "select", filters: {} };
  recs.push(rec);
  const q: Record<string, unknown> = {};
  q.select = () => q;
  q.insert = (v: unknown) => { rec.op = "insert"; rec.values = v; return q; };
  q.update = (v: unknown) => { rec.op = "update"; rec.values = v; return q; };
  q.delete = () => { rec.op = "delete"; return q; };
  q.eq = (k: string, v: unknown) => { rec.filters[k] = v; return q; };
  q.single = async () => respond(rec);
  q.maybeSingle = async () => respond(rec);
  q.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(respond(rec)).then(res, rej);
  return q;
}

// ---- the signed-in user: role is switchable, permission checks use the REAL matrix -------------
const PRACTICE = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
let role: Role = "organisation_owner";
const supabase = { from: chain, rpc: (...a: unknown[]) => rpc(...a) };
const session = () => ({ role, organisationId: ORG, practiceId: PRACTICE, user: { id: "user-1" }, supabase });
const requirePracticeContext = vi.fn();
vi.mock("@/lib/api/auth", () => ({ requirePracticeContext: (...a: unknown[]) => requirePracticeContext(...a) }));

// ---- the data layer (reads) is mocked: its queries are tested separately ------------------------
const itemDto = { id: "item-1", title: "Do you take walk-ins?" };
const loadKnowledgeOverview = vi.fn(async (..._a: unknown[]) => ({ practice: { id: PRACTICE } }));
const getItemDto = vi.fn(async (..._a: unknown[]): Promise<unknown> => itemDto);
const getServiceDto = vi.fn(async (..._a: unknown[]): Promise<unknown> => ({ id: "svc-1" }));
const getLocationDto = vi.fn(async (..._a: unknown[]): Promise<unknown> => ({ id: "loc-1" }));
const listLocations = vi.fn(async (..._a: unknown[]) => [{ id: "loc-1" }]);
const listVersions = vi.fn(async (..._a: unknown[]) => [{ versionNo: 2 }, { versionNo: 1 }]);
const loadPublishCheck = vi.fn();
vi.mock("@/lib/database/knowledge", () => ({
  loadKnowledgeOverview: (...a: unknown[]) => loadKnowledgeOverview(...a),
  getItemDto: (...a: unknown[]) => getItemDto(...a),
  getServiceDto: (...a: unknown[]) => getServiceDto(...a),
  getLocationDto: (...a: unknown[]) => getLocationDto(...a),
  listLocations: (...a: unknown[]) => listLocations(...a),
  listVersions: (...a: unknown[]) => listVersions(...a),
  loadPublishCheck: (...a: unknown[]) => loadPublishCheck(...a),
}));

const checkPostcodeExists = vi.fn(async (..._a: unknown[]): Promise<string> => "exists");
vi.mock("@/lib/address/postcode", () => ({ checkPostcodeExists: (...a: unknown[]) => checkPostcodeExists(...a) }));

const runTestTurn = vi.fn(async (..._a: unknown[]) => ({ reply: "ok", saved: false }));
vi.mock("@/lib/knowledge/test-turn", () => ({ runTestTurn: (...a: unknown[]) => runTestTurn(...a) }));
vi.mock("@/lib/supabase/admin", () => ({ createSupabaseAdminClient: () => ({ marker: "admin" }) }));
vi.mock("@/lib/database/ai", () => ({ createReceptionistStore: () => ({ marker: "store" }) }));

import { GET as getKnowledge } from "@/app/api/knowledge/route";
import { POST as createItem } from "@/app/api/knowledge/items/route";
import { PATCH as patchItem, DELETE as deleteItem } from "@/app/api/knowledge/items/[id]/route";
import { POST as archiveItem } from "@/app/api/knowledge/items/[id]/archive/route";
import { POST as unarchiveItem } from "@/app/api/knowledge/items/[id]/unarchive/route";
import { GET as itemHistory } from "@/app/api/knowledge/items/[id]/history/route";
import { POST as restoreItem } from "@/app/api/knowledge/items/[id]/restore/route";
import { POST as reviewItem } from "@/app/api/knowledge/items/[id]/review/route";
import { POST as createService } from "@/app/api/services/route";
import { PATCH as patchService, DELETE as deleteService } from "@/app/api/services/[id]/route";
import { POST as archiveService } from "@/app/api/services/[id]/archive/route";
import { POST as unarchiveService } from "@/app/api/services/[id]/unarchive/route";
import { GET as serviceHistory } from "@/app/api/services/[id]/history/route";
import { POST as restoreService } from "@/app/api/services/[id]/restore/route";
import { GET as listLocationsRoute, POST as createLocation } from "@/app/api/locations/route";
import { PATCH as patchLocation } from "@/app/api/locations/[id]/route";
import { GET as locationHistory } from "@/app/api/locations/[id]/history/route";
import { POST as restoreLocation } from "@/app/api/locations/[id]/restore/route";
import { PATCH as patchBusiness } from "@/app/api/knowledge/business/route";
import { POST as publish } from "@/app/api/knowledge/publish/route";
import { POST as discard } from "@/app/api/knowledge/discard/route";
import { POST as testAi } from "@/app/api/knowledge/test/route";

const ID = "3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b";
const OTHER_PRACTICE = "99999999-9999-4999-8999-999999999999";
const LOCATION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const json = (body: unknown) => new Request("http://x/api", { method: "POST", body: JSON.stringify(body) });
const empty = () => new Request("http://x/api", { method: "POST" });
const del = () => new Request("http://x/api", { method: "DELETE" });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) }) as never;
const body = async (res: Response) => (await res.json()) as { data?: Record<string, unknown>; error?: { code: string; message: string; details?: { path: string; message: string }[] } };

const itemRow = (over: Record<string, unknown> = {}) => ({ id: ID, practice_id: PRACTICE, status: "published", published_at: "2026-11-01", draft: null, effective_from: null, expires_on: null, ...over });
const writes = (table: string, op: Rec["op"]) => recs.filter((r) => r.table === table && r.op === op);
const onlyWrite = (table: string, op: Rec["op"]) => { const w = writes(table, op); expect(w).toHaveLength(1); return w[0]; };

beforeEach(() => {
  recs.length = 0; role = "organisation_owner";
  respond = () => ({ data: null, error: null });
  rpc.mockReset(); rpc.mockResolvedValue({ data: { items: 1 }, error: null });
  for (const m of [loadKnowledgeOverview, getItemDto, getServiceDto, getLocationDto, listLocations, listVersions, runTestTurn, checkPostcodeExists]) m.mockClear();
  loadPublishCheck.mockReset();
  loadPublishCheck.mockResolvedValue({ check: { canPublish: true, errors: [], warnings: [{ level: "warning", section: "item", label: "FAQs", message: "There are no FAQs yet." }] }, pending: 3 });
  _resetRateLimits();
  requirePracticeContext.mockReset();
  requirePracticeContext.mockImplementation(async (opts?: { permission?: Permission | Permission[] }) => {
    const needed = opts?.permission === undefined ? [] : [opts.permission].flat();
    if (needed.some((p) => !roleHasPermission(role, p))) throw new ApiError(403, "forbidden", "Your role cannot perform this action");
    return session();
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const signedOut = () => requirePracticeContext.mockRejectedValue(new ApiError(401, "unauthorized", "Authentication required"));

// ============================================================================ overview
describe("GET /api/knowledge", () => {
  it("returns the overview for the session's practice, requires knowledge.view, and passes the caller's identity", async () => {
    const res = await getKnowledge();
    expect(res.status).toBe(200);
    expect((await body(res)).data).toEqual({ practice: { id: PRACTICE } });
    expect(requirePracticeContext).toHaveBeenCalledWith({ permission: "knowledge.view" });
    expect(loadKnowledgeOverview).toHaveBeenCalledWith(supabase, { practiceId: PRACTICE, organisationId: ORG, userId: "user-1", role: "organisation_owner" });
  });
  it("signed-out callers get 401", async () => {
    signedOut();
    expect((await getKnowledge()).status).toBe(401);
  });
});

// ============================================================================ items: create
describe("POST /api/knowledge/items", () => {
  const faq = { scope: "practice", category: "faqs", title: "Do you take walk-ins?", body: "Yes, subject to availability." };
  const idsFromBody = { practice_id: OTHER_PRACTICE, practiceId: OTHER_PRACTICE, organisation_id: "evil-org", organisationId: "evil-org", status: "published", draft: { x: 1 }, version_no: 9, clinically_reviewed_on: "2026-01-01" };

  beforeEach(() => { respond = (r) => (r.op === "insert" ? { data: { id: ID }, error: null } : { data: null, error: null }); });

  it("creates a practice item: ids from the session, never from the body; no status, draft, version or review field is written", async () => {
    const res = await createItem(json({ ...faq, ...idsFromBody }));
    expect(res.status).toBe(201);
    expect((await body(res)).data).toEqual(itemDto);
    const insert = onlyWrite("knowledge_items", "insert").values as Record<string, unknown>;
    expect(insert).toMatchObject({ organisation_id: ORG, practice_id: PRACTICE, location_id: null, category: "faqs", title: faq.title, body: faq.body, ai_visible: true, sort_order: 0, data: {} });
    for (const k of ["status", "draft", "version_no", "clinically_reviewed_on", "published_at"]) expect(insert).not.toHaveProperty(k);
    expect(JSON.stringify(insert)).not.toContain("evil-org");
    expect(JSON.stringify(insert)).not.toContain(OTHER_PRACTICE);
    expect(getItemDto).toHaveBeenCalledWith(supabase, expect.objectContaining({ practiceId: PRACTICE }), ID);
  });

  it("creates a location item after checking the location belongs to this practice", async () => {
    respond = (r) => (r.table === "locations" ? { data: { id: LOCATION }, error: null } : { data: { id: ID }, error: null });
    const res = await createItem(json({ ...faq, scope: "location", locationId: LOCATION, slot: "parking_directions", effectiveFrom: "2026-01-01", expiresOn: "2026-12-31", aiVisible: false, sortOrder: 4, keywords: "car park" }));
    expect(res.status).toBe(201);
    expect(recs.find((r) => r.table === "locations")!.filters).toEqual({ practice_id: PRACTICE, id: LOCATION });
    expect(onlyWrite("knowledge_items", "insert").values).toMatchObject({ practice_id: PRACTICE, location_id: LOCATION, slot: "parking_directions", effective_from: "2026-01-01", expires_on: "2026-12-31", ai_visible: false, sort_order: 4, keywords: "car park" });
  });

  it("rejects a location that is not part of this practice (and writes nothing)", async () => {
    respond = () => ({ data: null, error: null });
    const res = await createItem(json({ ...faq, scope: "location", locationId: LOCATION }));
    expect(res.status).toBe(422);
    expect((await body(res)).error!.message).toContain("not part of this practice");
    expect(writes("knowledge_items", "insert")).toHaveLength(0);
  });

  it("organisation scope: only an organisation owner; the practice is null and the organisation comes from the session", async () => {
    for (const r of ["practice_manager", "receptionist", "dentist", "admin_staff"] as Role[]) {
      role = r;
      const res = await createItem(json({ ...faq, scope: "organisation" }));
      expect(res.status, r).toBe(403);
    }
    expect(writes("knowledge_items", "insert")).toHaveLength(0);
    role = "organisation_owner";
    expect((await createItem(json({ ...faq, scope: "organisation", ...idsFromBody }))).status).toBe(201);
    expect(onlyWrite("knowledge_items", "insert").values).toMatchObject({ organisation_id: ORG, practice_id: null, location_id: null });
  });

  it("practice scope needs knowledge.edit: managers may, receptionists, dentists and admin staff may not (403 even for an invalid body)", async () => {
    role = "practice_manager";
    expect((await createItem(json(faq))).status).toBe(201);
    for (const r of ["receptionist", "dentist", "admin_staff"] as Role[]) {
      role = r;
      expect((await createItem(json(faq))).status, r).toBe(403);
      expect((await createItem(json({}))).status, `${r} invalid`).toBe(403);
    }
  });

  it("validates input with field paths, and malformed JSON is a 400", async () => {
    const res = await createItem(json({ scope: "practice", category: "faqs", title: "", body: "" }));
    expect(res.status).toBe(422);
    expect((await body(res)).error!.details!.map((d) => d.path)).toEqual(expect.arrayContaining(["title", "body"]));
    const dates = await createItem(json({ ...faq, effectiveFrom: "2026-12-31", expiresOn: "2026-01-01" }));
    expect(dates.status).toBe(422);
    expect((await body(dates)).error!.details![0].path).toBe("expiresOn");
    expect((await createItem(json({ ...faq, scope: "location" }))).status).toBe(422);
    expect((await createItem(new Request("http://x", { method: "POST", body: "{nope" }))).status).toBe(400);
    expect(writes("knowledge_items", "insert")).toHaveLength(0);
  });

  it("maps database errors: duplicate slot 409, override rule 422, unknown category 422, row-level security 403", async () => {
    const fail = (code: string, message: string) => { respond = (r) => (r.op === "insert" ? { data: null, error: { code, message } } : { data: null, error: null }); };
    fail("23505", 'duplicate key value violates unique constraint "knowledge_items_slot_per_scope"');
    let res = await createItem(json({ ...faq, slot: "cancellation_policy" }));
    expect(res.status).toBe(409);
    expect((await body(res)).error!.message).toContain("Edit it, or archive it first");
    fail("23514", "an item can only override an item with a broader scope");
    res = await createItem(json({ ...faq, overridesItemId: ID }));
    expect(res.status).toBe(422);
    expect((await body(res)).error!.message).toBe("an item can only override an item with a broader scope");
    fail("23514", 'new row violates check constraint "knowledge_items_dates"');
    expect((await body(await createItem(json(faq)))).error!.message).toContain("expiry date");
    fail("23503", "violates foreign key constraint");
    expect((await createItem(json({ ...faq, category: "mystery" }))).status).toBe(422);
    fail("42501", "new row violates row-level security policy");
    expect((await createItem(json(faq))).status).toBe(403);
    fail("XX000", "secret internal detail");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const err = await createItem(json(faq));
    expect(err.status).toBe(500);
    expect(JSON.stringify(await err.json())).not.toContain("secret internal detail");
  });

  it("signed-out callers get 401", async () => {
    signedOut();
    expect((await createItem(json(faq))).status).toBe(401);
  });
});

// ============================================================================ items: edit
describe("PATCH /api/knowledge/items/[id]", () => {
  const setRow = (row: Record<string, unknown> | null) => { respond = (r) => (r.op === "select" ? { data: row, error: null } : { data: null, error: null }); };

  it("saves wording to the DRAFT only, merged with the existing draft; live columns are never written", async () => {
    setRow(itemRow({ draft: { title: "Earlier draft title" } }));
    const res = await patchItem(json({ body: "New answer", expiresOn: "2027-01-31", sortOrder: 3, keywords: "walk in" }), ctx(ID));
    expect(res.status).toBe(200);
    const update = onlyWrite("knowledge_items", "update");
    expect(update.values).toEqual({ draft: { title: "Earlier draft title", body: "New answer", expires_on: "2027-01-31", sort_order: 3, keywords: "walk in" } });
    expect(update.filters).toEqual({ id: ID });
    const read = recs.find((r) => r.op === "select" && r.table === "knowledge_items")!;
    expect(read.filters).toEqual({ id: ID, organisation_id: ORG });
  });

  it("aiVisible is an immediate safety switch: a direct column update, not a draft entry", async () => {
    setRow(itemRow());
    await patchItem(json({ aiVisible: false }), ctx(ID));
    expect(onlyWrite("knowledge_items", "update").values).toEqual({ ai_visible: false });
  });

  it("aiVisible together with wording changes updates both in one statement", async () => {
    setRow(itemRow());
    await patchItem(json({ aiVisible: true, title: "T" }), ctx(ID));
    expect(onlyWrite("knowledge_items", "update").values).toEqual({ draft: { title: "T" }, ai_visible: true });
  });

  it("ignores anything the client must not change (scope, category, status, practice, version, review)", async () => {
    setRow(itemRow());
    await patchItem(json({ title: "T", scope: "organisation", category: "policies", status: "published", practice_id: OTHER_PRACTICE, version_no: 5, clinically_reviewed_on: "2026-01-01", slot: "x" }), ctx(ID));
    expect(onlyWrite("knowledge_items", "update").values).toEqual({ draft: { title: "T" } });
  });

  it("422 for an empty patch or inconsistent dates (checked against live values too); 404 for unknown or malformed ids", async () => {
    setRow(itemRow({ effective_from: "2026-06-01" }));
    expect((await patchItem(json({}), ctx(ID))).status).toBe(422);
    const bad = await patchItem(json({ expiresOn: "2026-01-01" }), ctx(ID));
    expect(bad.status).toBe(422);
    expect((await body(bad)).error!.message).toContain("expiry date");
    setRow(null);
    expect((await patchItem(json({ title: "T" }), ctx(ID))).status).toBe(404);
    expect((await patchItem(json({ title: "T" }), ctx("not-a-uuid"))).status).toBe(404);
    expect(writes("knowledge_items", "update")).toHaveLength(0);
  });

  it("an item of another practice in the same organisation is 404 here, whatever RLS would show an owner", async () => {
    setRow(itemRow({ practice_id: OTHER_PRACTICE }));
    expect((await patchItem(json({ title: "T" }), ctx(ID))).status).toBe(404);
    expect(writes("knowledge_items", "update")).toHaveLength(0);
  });

  it("archived items must be restored before editing (409)", async () => {
    setRow(itemRow({ status: "archived" }));
    const res = await patchItem(json({ title: "T" }), ctx(ID));
    expect(res.status).toBe(409);
    expect((await body(res)).error!.message).toContain("Restore");
  });

  it("organisation-shared items can be edited only by an organisation owner", async () => {
    setRow(itemRow({ practice_id: null }));
    role = "practice_manager";
    expect((await patchItem(json({ title: "T" }), ctx(ID))).status).toBe(403);
    expect(writes("knowledge_items", "update")).toHaveLength(0);
    role = "organisation_owner";
    expect((await patchItem(json({ title: "T" }), ctx(ID))).status).toBe(200);
  });

  it("roles without knowledge.edit get 403 before anything is read", async () => {
    for (const r of ["receptionist", "dentist", "admin_staff"] as Role[]) {
      role = r; recs.length = 0;
      expect((await patchItem(json({ title: "T" }), ctx(ID))).status, r).toBe(403);
      expect(recs, r).toHaveLength(0);
    }
  });

  it("maps a database error on update", async () => {
    respond = (r) => (r.op === "select" ? { data: itemRow(), error: null } : { data: null, error: { code: "42501", message: "rls" } });
    expect((await patchItem(json({ title: "T" }), ctx(ID))).status).toBe(403);
  });
});

// ============================================================================ items: archive, restore, delete
describe("archive, unarchive and delete", () => {
  const setRow = (row: Record<string, unknown> | null, deleted: unknown[] = [{ id: ID }]) => {
    respond = (r) => (r.op === "select" ? { data: row, error: null } : r.op === "delete" ? { data: deleted, error: null } : { data: null, error: null });
  };

  it("archive is immediate: a status update only", async () => {
    setRow(itemRow());
    const res = await archiveItem(empty(), ctx(ID));
    expect(res.status).toBe(200);
    expect(onlyWrite("knowledge_items", "update").values).toEqual({ status: "archived" });
    expect((await body(res)).data).toEqual(itemDto);
  });
  it("archiving twice is a 409; unknown id is 404; malformed id is 404", async () => {
    setRow(itemRow({ status: "archived" }));
    expect((await archiveItem(empty(), ctx(ID))).status).toBe(409);
    setRow(null);
    expect((await archiveItem(empty(), ctx(ID))).status).toBe(404);
    expect((await archiveItem(empty(), ctx("nope"))).status).toBe(404);
  });
  it("unarchive restores as a DRAFT, and only archived content", async () => {
    setRow(itemRow({ status: "archived" }));
    expect((await unarchiveItem(empty(), ctx(ID))).status).toBe(200);
    expect(onlyWrite("knowledge_items", "update").values).toEqual({ status: "draft" });
    recs.length = 0;
    setRow(itemRow({ status: "published" }));
    const res = await unarchiveItem(empty(), ctx(ID));
    expect(res.status).toBe(409);
    expect((await body(res)).error!.message).toContain("Only archived");
    expect(writes("knowledge_items", "update")).toHaveLength(0);
  });
  it("a database guard on the transition surfaces as 409, not 500", async () => {
    respond = (r) => (r.op === "select" ? { data: itemRow(), error: null } : { data: null, error: { code: "42501", message: "status can only change to archived, or from archived back to draft" } });
    expect((await archiveItem(empty(), ctx(ID))).status).toBe(409);
  });
  it("shared items need organisation.manage; practice items need knowledge.edit", async () => {
    setRow(itemRow({ practice_id: null }));
    role = "practice_manager";
    expect((await archiveItem(empty(), ctx(ID))).status).toBe(403);
    role = "receptionist";
    setRow(itemRow());
    expect((await archiveItem(empty(), ctx(ID))).status).toBe(403);
    expect((await unarchiveItem(empty(), ctx(ID))).status).toBe(403);
    expect(writes("knowledge_items", "update")).toHaveLength(0);
  });

  it("delete: only never-published drafts", async () => {
    setRow(itemRow({ status: "draft", published_at: null }));
    const res = await deleteItem(del(), ctx(ID));
    expect(res.status).toBe(200);
    expect(onlyWrite("knowledge_items", "delete").filters).toEqual({ id: ID });
  });
  it("delete: published content is archived, not deleted (409 with that message)", async () => {
    setRow(itemRow({ status: "published" }));
    const res = await deleteItem(del(), ctx(ID));
    expect(res.status).toBe(409);
    expect((await body(res)).error!.message).toBe("Published content is archived, not deleted.");
    expect(writes("knowledge_items", "delete")).toHaveLength(0);
    setRow(itemRow({ status: "draft", published_at: "2026-11-01" }));      // a restored draft was published before
    expect((await deleteItem(del(), ctx(ID))).status).toBe(409);
  });
  it("delete: if row-level security removes nothing it is still a 409, and missing is 404", async () => {
    setRow(itemRow({ status: "draft", published_at: null }), []);
    expect((await deleteItem(del(), ctx(ID))).status).toBe(409);
    setRow(null);
    expect((await deleteItem(del(), ctx(ID))).status).toBe(404);
  });
});

describe("history, restore and review", () => {
  const exists = () => { respond = (r) => (r.op === "select" ? { data: itemRow(), error: null } : { data: null, error: null }); };

  it("history lists versions for an item in this organisation; viewers of any role may read it", async () => {
    exists();
    for (const r of ["dentist", "receptionist", "admin_staff", "practice_manager"] as Role[]) {
      role = r;
      const res = await itemHistory(new Request("http://x"), ctx(ID));
      expect(res.status, r).toBe(200);
    }
    expect(listVersions).toHaveBeenCalledWith(supabase, "item", ID);
    expect((await body(await itemHistory(new Request("http://x"), ctx(ID)))).data).toEqual([{ versionNo: 2 }, { versionNo: 1 }]);
  });
  it("history: 404 for an item not visible in this practice, and for malformed ids", async () => {
    respond = () => ({ data: null, error: null });
    expect((await itemHistory(new Request("http://x"), ctx(ID))).status).toBe(404);
    expect((await itemHistory(new Request("http://x"), ctx("nope"))).status).toBe(404);
    expect(listVersions).not.toHaveBeenCalled();
  });

  it("restore calls the database function with the entity, id and version, and returns it as a draft", async () => {
    exists();
    rpc.mockResolvedValue({ data: { restored_version: 2, as_draft: true }, error: null });
    const res = await restoreItem(json({ versionNo: 2 }), ctx(ID));
    expect(res.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("restore_knowledge_version", { p_entity_type: "item", p_entity_id: ID, p_version_no: 2 });
    expect((await body(res)).data).toMatchObject({ restored: true, versionNo: 2, as_draft: true });
  });
  it("restore: validates the version, needs knowledge.edit, maps P0002 to 404 and 42501 to 403", async () => {
    exists();
    expect((await restoreItem(json({ versionNo: 0 }), ctx(ID))).status).toBe(422);
    expect((await restoreItem(json({}), ctx(ID))).status).toBe(422);
    expect(rpc).not.toHaveBeenCalled();
    rpc.mockResolvedValue({ data: null, error: { code: "P0002", message: "version not found" } });
    expect((await restoreItem(json({ versionNo: 9 }), ctx(ID))).status).toBe(404);
    rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "no permission" } });
    expect((await restoreItem(json({ versionNo: 1 }), ctx(ID))).status).toBe(403);
    role = "dentist";
    rpc.mockClear();
    expect((await restoreItem(json({ versionNo: 1 }), ctx(ID))).status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("review: only clinicians (dentists, organisation owners) may confirm clinical wording", async () => {
    rpc.mockResolvedValue({ data: { reviewed_on: "2026-12-02" }, error: null });
    for (const r of ["dentist", "organisation_owner"] as Role[]) {
      role = r;
      expect((await reviewItem(empty(), ctx(ID))).status, r).toBe(200);
    }
    expect(rpc).toHaveBeenCalledWith("review_knowledge_item", { p_item_id: ID });
    rpc.mockClear();
    for (const r of ["practice_manager", "receptionist", "admin_staff"] as Role[]) {
      role = r;
      expect((await reviewItem(empty(), ctx(ID))).status, r).toBe(403);
    }
    expect(rpc).not.toHaveBeenCalled();
  });
  it("review: maps the database's refusals (wrong category, not published) to 422, no permission to 403", async () => {
    role = "dentist";
    rpc.mockResolvedValue({ data: null, error: { code: "22023", message: "this category does not need clinical review" } });
    const res = await reviewItem(empty(), ctx(ID));
    expect(res.status).toBe(422);
    expect((await body(res)).error!.message).toBe("this category does not need clinical review");
    rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "item not found or no permission" } });
    expect((await reviewItem(empty(), ctx(ID))).status).toBe(403);
    expect((await reviewItem(empty(), ctx("nope"))).status).toBe(404);
  });
});

// ============================================================================ services
describe("services", () => {
  const svc = { name: "Routine Check-up", priceCents: 5500, durationMinutes: 20, priceIsFrom: false, keywords: "exam, six monthly", effectiveFrom: "2026-01-01", aiVisible: false };
  const setRow = (row: Record<string, unknown> | null, deleted: unknown[] = [{ id: ID }]) => {
    respond = (r) => (r.op === "select" ? { data: row, error: null } : r.op === "delete" ? { data: deleted, error: null } : r.op === "insert" ? { data: { id: ID }, error: null } : { data: null, error: null });
  };
  const sRow = (over: Record<string, unknown> = {}) => ({ id: ID, practice_id: PRACTICE, status: "published", published_at: "2026-11-01", draft: null, effective_from: null, expires_on: null, ...over });

  it("creates a service in the session's practice with every new control; body ids and status are ignored", async () => {
    setRow(null);
    const res = await createService(json({ ...svc, practice_id: OTHER_PRACTICE, status: "published", draft: { x: 1 } }));
    expect(res.status).toBe(201);
    expect((await body(res)).data).toEqual({ id: "svc-1" });
    const insert = onlyWrite("services", "insert").values as Record<string, unknown>;
    expect(insert).toMatchObject({ practice_id: PRACTICE, name: "Routine Check-up", price_cents: 5500, duration_minutes: 20, price_is_from: false, keywords: "exam, six monthly", effective_from: "2026-01-01", ai_visible: false, is_active: true, sort_order: 0, location_id: null, overrides_service_id: null });
    for (const k of ["status", "draft", "version_no"]) expect(insert).not.toHaveProperty(k);
    expect(JSON.stringify(insert)).not.toContain(OTHER_PRACTICE);
  });
  it("a location price checks the location is in this practice", async () => {
    respond = (r) => (r.table === "locations" ? { data: null, error: null } : { data: { id: ID }, error: null });
    const res = await createService(json({ ...svc, locationId: LOCATION }));
    expect(res.status).toBe(422);
    expect(writes("services", "insert")).toHaveLength(0);
    respond = (r) => (r.table === "locations" ? { data: { id: LOCATION }, error: null } : { data: { id: ID }, error: null });
    expect((await createService(json({ ...svc, locationId: LOCATION, overridesServiceId: ID }))).status).toBe(201);
    expect(onlyWrite("services", "insert").values).toMatchObject({ location_id: LOCATION, overrides_service_id: ID });
  });
  it("validates prices, durations and dates; needs knowledge.edit", async () => {
    setRow(null);
    for (const bad of [{ name: "" }, { name: "x", priceCents: -1 }, { name: "x", priceCents: 35.5 }, { name: "x", durationMinutes: 2 }, { name: "x", effectiveFrom: "2026-12-31", expiresOn: "2026-01-01" }]) {
      expect((await createService(json(bad))).status, JSON.stringify(bad)).toBe(422);
    }
    expect((await createService(new Request("http://x", { method: "POST", body: "{" }))).status).toBe(400);
    for (const r of ["receptionist", "dentist", "admin_staff"] as Role[]) { role = r; expect((await createService(json(svc))).status, r).toBe(403); }
    expect(writes("services", "insert")).toHaveLength(0);
    signedOut();
    expect((await createService(json(svc))).status).toBe(401);
  });

  it("PATCH saves prices to the draft; aiVisible is immediate; location and override cannot be changed", async () => {
    setRow(sRow({ draft: { name: "Earlier" } }));
    await patchService(json({ priceCents: 6000, aiVisible: false, locationId: LOCATION, overridesServiceId: ID, status: "published" }), ctx(ID));
    expect(onlyWrite("services", "update").values).toEqual({ draft: { name: "Earlier", price_cents: 6000 }, ai_visible: false });
    expect(recs.find((r) => r.op === "select")!.filters).toEqual({ id: ID, practice_id: PRACTICE });
  });
  it("PATCH: 422 empty / inconsistent dates, 404 unknown or other practice's, 409 archived", async () => {
    setRow(sRow({ expires_on: "2026-01-01" }));
    expect((await patchService(json({}), ctx(ID))).status).toBe(422);
    expect((await patchService(json({ effectiveFrom: "2026-12-31" }), ctx(ID))).status).toBe(422);
    setRow(null);
    expect((await patchService(json({ name: "x" }), ctx(ID))).status).toBe(404);
    setRow(sRow({ status: "archived" }));
    expect((await patchService(json({ name: "x" }), ctx(ID))).status).toBe(409);
    expect(writes("services", "update")).toHaveLength(0);
  });
  it("archive and unarchive follow the same rules as items", async () => {
    setRow(sRow());
    expect((await archiveService(empty(), ctx(ID))).status).toBe(200);
    expect(onlyWrite("services", "update").values).toEqual({ status: "archived" });
    recs.length = 0;
    setRow(sRow({ status: "archived" }));
    expect((await unarchiveService(empty(), ctx(ID))).status).toBe(200);
    expect(onlyWrite("services", "update").values).toEqual({ status: "draft" });
    setRow(sRow({ status: "published" }));
    expect((await unarchiveService(empty(), ctx(ID))).status).toBe(409);
  });
  it("delete only never-published drafts", async () => {
    setRow(sRow({ status: "draft", published_at: null }));
    expect((await deleteService(del(), ctx(ID))).status).toBe(200);
    setRow(sRow());
    const res = await deleteService(del(), ctx(ID));
    expect(res.status).toBe(409);
    expect((await body(res)).error!.message).toBe("Published content is archived, not deleted.");
  });
  it("history and restore use the service entity type", async () => {
    setRow(sRow());
    expect((await serviceHistory(new Request("http://x"), ctx(ID))).status).toBe(200);
    expect(listVersions).toHaveBeenCalledWith(supabase, "service", ID);
    rpc.mockResolvedValue({ data: { restored_version: 1 }, error: null });
    expect((await restoreService(json({ versionNo: 1 }), ctx(ID))).status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("restore_knowledge_version", { p_entity_type: "service", p_entity_id: ID, p_version_no: 1 });
  });
  it("every write needs knowledge.edit", async () => {
    setRow(sRow());
    role = "dentist";
    for (const call of [() => patchService(json({ name: "x" }), ctx(ID)), () => deleteService(del(), ctx(ID)), () => archiveService(empty(), ctx(ID)), () => unarchiveService(empty(), ctx(ID)), () => restoreService(json({ versionNo: 1 }), ctx(ID))]) {
      expect((await call()).status).toBe(403);
    }
    expect(recs).toHaveLength(0);
  });
});

// ============================================================================ locations
describe("locations", () => {
  const details = { name: "Elm Street North", addressLine1: "9 North Rd", city: "Leeds", postcode: "ls29ab", phone: "0113 496 0000", openingHours: { mon: { open: "09:00", close: "17:00" } } };
  const setRow = (row: Record<string, unknown> | null) => { respond = (r) => (r.op === "select" ? { data: row, error: null } : r.op === "insert" ? { data: { id: ID }, error: null } : { data: null, error: null }); };

  it("GET lists the practice's locations for any member", async () => {
    for (const r of ["dentist", "receptionist", "admin_staff", "practice_manager", "organisation_owner"] as Role[]) {
      role = r;
      expect((await listLocationsRoute()).status, r).toBe(200);
    }
    expect(listLocations).toHaveBeenCalledWith(supabase, PRACTICE);
  });

  it("POST creates the location with its name only live and the details in the DRAFT (normalised)", async () => {
    setRow(null);
    const res = await createLocation(json({ ...details, practice_id: OTHER_PRACTICE, is_primary: true, draft: { evil: 1 } }));
    expect(res.status).toBe(201);
    const insert = onlyWrite("locations", "insert").values as { practice_id: string; name: string; draft: Record<string, unknown> };
    expect(insert.practice_id).toBe(PRACTICE);
    expect(insert.name).toBe("Elm Street North");
    expect(insert.draft).toMatchObject({ address_line1: "9 North Rd", city: "Leeds", postcode: "LS2 9AB", opening_hours: { mon: { open: "09:00", close: "17:00" } } });
    expect(String(insert.draft.phone)).toMatch(/^\+44/);
    expect(insert.draft).not.toHaveProperty("evil");
    expect(insert).not.toHaveProperty("is_primary");
    expect(checkPostcodeExists).toHaveBeenCalledWith("LS2 9AB");
  });
  it("POST with only a name sends a null draft", async () => {
    setRow(null);
    await createLocation(json({ name: "Pop-up" }));
    expect(onlyWrite("locations", "insert").values).toEqual({ practice_id: PRACTICE, name: "Pop-up", draft: null });
  });
  it("POST: a postcode that does not exist is a 422 on the postcode field; an unreachable postcode service fails open", async () => {
    setRow(null);
    checkPostcodeExists.mockResolvedValueOnce("not_found");
    const res = await createLocation(json(details));
    expect(res.status).toBe(422);
    expect((await body(res)).error!.details![0].path).toBe("postcode");
    expect(writes("locations", "insert")).toHaveLength(0);
    checkPostcodeExists.mockResolvedValueOnce("unavailable");
    expect((await createLocation(json(details))).status).toBe(201);
  });
  it("POST validates postcode format, phone and hours; duplicate name is 409; needs locations.manage", async () => {
    setRow(null);
    for (const bad of [{ name: "x", postcode: "nope" }, { name: "x", phone: "+1 202 555 0123" }, { name: "x", openingHours: { mon: { open: "18:00", close: "09:00" } } }, { name: "" }]) {
      expect((await createLocation(json(bad))).status, JSON.stringify(bad)).toBe(422);
    }
    respond = (r) => (r.op === "insert" ? { data: null, error: { code: "23505", message: 'violates unique constraint "locations_name_per_practice"' } } : { data: null, error: null });
    const dup = await createLocation(json({ name: "Elm Street North" }));
    expect(dup.status).toBe(409);
    expect((await body(dup)).error!.message).toContain("already exists");
    for (const r of ["receptionist", "dentist", "admin_staff"] as Role[]) { role = r; expect((await createLocation(json({ name: "x" }))).status, r).toBe(403); }
    role = "practice_manager";
    setRow(null);
    expect((await createLocation(json({ name: "x" }))).status).toBe(201);
  });

  it("PATCH: name and isActive are direct; details merge into the draft; the practice filter is applied", async () => {
    setRow({ id: ID, draft: { city: "Leeds" } });
    const res = await patchLocation(json({ name: "Elm North", isActive: false, phone: "0113 496 0001", postcode: "ls29ab", practice_id: OTHER_PRACTICE, is_primary: true }), ctx(ID));
    expect(res.status).toBe(200);
    const update = onlyWrite("locations", "update");
    expect(update.values).toMatchObject({ name: "Elm North", is_active: false, draft: { city: "Leeds", postcode: "LS2 9AB" } });
    expect(update.values).not.toHaveProperty("is_primary");
    expect(update.values).not.toHaveProperty("practice_id");
    expect(update.filters).toEqual({ id: ID, practice_id: PRACTICE });
  });
  it("PATCH: only the name leaves the draft untouched; 422 empty; 404 unknown; 403 without locations.manage", async () => {
    setRow({ id: ID, draft: null });
    await patchLocation(json({ name: "Renamed" }), ctx(ID));
    expect(onlyWrite("locations", "update").values).toEqual({ name: "Renamed" });
    expect((await patchLocation(json({}), ctx(ID))).status).toBe(422);
    setRow(null);
    expect((await patchLocation(json({ name: "x" }), ctx(ID))).status).toBe(404);
    expect((await patchLocation(json({ name: "x" }), ctx("nope"))).status).toBe(404);
    role = "receptionist";
    expect((await patchLocation(json({ name: "x" }), ctx(ID))).status).toBe(403);
  });
  it("PATCH: a nonexistent postcode is refused before anything is read or written", async () => {
    setRow({ id: ID, draft: null });
    checkPostcodeExists.mockResolvedValueOnce("not_found");
    expect((await patchLocation(json({ postcode: "ls29ab" }), ctx(ID))).status).toBe(422);
    expect(recs).toHaveLength(0);
  });
  it("history and restore use the location entity type; restore needs locations.manage", async () => {
    respond = (r) => (r.op === "select" ? { data: { id: ID }, error: null } : { data: null, error: null });
    expect((await locationHistory(new Request("http://x"), ctx(ID))).status).toBe(200);
    expect(listVersions).toHaveBeenCalledWith(supabase, "location", ID);
    rpc.mockResolvedValue({ data: { restored_version: 1 }, error: null });
    role = "practice_manager";
    expect((await restoreLocation(json({ versionNo: 1 }), ctx(ID))).status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("restore_knowledge_version", { p_entity_type: "location", p_entity_id: ID, p_version_no: 1 });
    role = "receptionist";
    expect((await restoreLocation(json({ versionNo: 1 }), ctx(ID))).status).toBe(403);
  });
});

// ============================================================================ practice name
describe("PATCH /api/knowledge/business", () => {
  it("saves the pending practice name to the settings draft, merged with what is there", async () => {
    respond = (r) => (r.op === "select" ? { data: { draft: { name: "Old pending" } }, error: null } : { data: null, error: null });
    const res = await patchBusiness(json({ name: " Elm Street Dental Studio ", practice_id: OTHER_PRACTICE }));
    expect(res.status).toBe(200);
    const update = onlyWrite("practice_settings", "update");
    expect(update.values).toEqual({ draft: { name: "Elm Street Dental Studio" } });
    expect(update.filters).toEqual({ practice_id: PRACTICE });
  });
  it("422 for an empty name, 403 without knowledge.edit", async () => {
    expect((await patchBusiness(json({ name: "  " }))).status).toBe(422);
    role = "receptionist";
    expect((await patchBusiness(json({ name: "x" }))).status).toBe(403);
    expect(writes("practice_settings", "update")).toHaveLength(0);
  });
});

// ============================================================================ publish, discard
describe("POST /api/knowledge/publish", () => {
  it("publishes the practice with a note: validation first, then the database function; warnings returned", async () => {
    rpc.mockResolvedValue({ data: { items: 2, services: 1, locations: 0, version: 4 }, error: null });
    const res = await publish(json({ note: "Spring prices" }));
    expect(res.status).toBe(200);
    expect(loadPublishCheck).toHaveBeenCalledWith(supabase, expect.objectContaining({ practiceId: PRACTICE }), "practice");
    expect(rpc).toHaveBeenCalledWith("publish_knowledge", { p_practice_id: PRACTICE, p_note: "Spring prices" });
    expect((await body(res)).data).toMatchObject({ published: true, scope: "practice", version: 4, items: 2, warnings: [{ message: "There are no FAQs yet." }] });
  });
  it("an empty body publishes the practice with no note", async () => {
    await publish(empty());
    expect(rpc).toHaveBeenCalledWith("publish_knowledge", { p_practice_id: PRACTICE, p_note: null });
  });
  it("scope organisation publishes the shared items through its own function (owners only)", async () => {
    role = "practice_manager";
    expect((await publish(json({ scope: "organisation" }))).status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();
    role = "organisation_owner";
    expect((await publish(json({ scope: "organisation", note: "Group policy" }))).status).toBe(200);
    expect(loadPublishCheck).toHaveBeenCalledWith(supabase, expect.anything(), "organisation");
    expect(rpc).toHaveBeenCalledWith("publish_shared_knowledge", { p_organisation_id: ORG, p_note: "Group policy" });
  });
  it("practice scope needs knowledge.publish: managers and owners only", async () => {
    for (const r of ["receptionist", "dentist", "admin_staff"] as Role[]) { role = r; expect((await publish(json({}))).status, r).toBe(403); }
    expect(rpc).not.toHaveBeenCalled();
    expect(loadPublishCheck).not.toHaveBeenCalled();
    role = "practice_manager";
    expect((await publish(json({}))).status).toBe(200);
  });
  it("409 when nothing is pending", async () => {
    loadPublishCheck.mockResolvedValue({ check: { canPublish: true, errors: [], warnings: [] }, pending: 0 });
    const res = await publish(json({}));
    expect(res.status).toBe(409);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("422 with a list of problems when validation fails, and nothing is published", async () => {
    loadPublishCheck.mockResolvedValue({
      check: { canPublish: false, warnings: [], errors: [{ level: "error", section: "item", id: "i-1", label: "Walk-ins", message: "Enter the details" }, { level: "error", section: "practice", label: "Practice name", message: "Enter the practice name." }] },
      pending: 2,
    });
    const res = await publish(json({}));
    expect(res.status).toBe(422);
    expect((await body(res)).error!.details).toEqual([{ path: "item.i-1", message: "Walk-ins: Enter the details" }, { path: "practice", message: "Practice name: Enter the practice name." }]);
    expect(rpc).not.toHaveBeenCalled();
  });
  it("maps database refusals: a check violation aborts with 422 'Nothing was published', no permission is 403", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "23514", message: "violates check constraint" } });
    const res = await publish(json({}));
    expect(res.status).toBe(422);
    expect((await body(res)).error!.message).toContain("Nothing was published");
    rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "no" } });
    expect((await publish(json({}))).status).toBe(403);
  });
  it("rejects an unknown scope or an over-long note; signed-out is 401", async () => {
    expect((await publish(json({ scope: "location" }))).status).toBe(422);
    expect((await publish(json({ note: "x".repeat(301) }))).status).toBe(422);
    expect((await publish(new Request("http://x", { method: "POST", body: "{nope" }))).status).toBe(400);
    signedOut();
    expect((await publish(json({}))).status).toBe(401);
  });
});

describe("POST /api/knowledge/discard", () => {
  it("discards this practice's drafts by default", async () => {
    rpc.mockResolvedValue({ data: { removed_items: 2, removed_services: 1 }, error: null });
    const res = await discard(empty());
    expect(res.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("discard_knowledge_drafts", { p_practice_id: PRACTICE });
    expect((await body(res)).data).toMatchObject({ discarded: true, scope: "practice", removed_items: 2 });
  });
  it("scope organisation uses the shared function and needs an organisation owner", async () => {
    role = "practice_manager";
    expect((await discard(json({ scope: "organisation" }))).status).toBe(403);
    role = "organisation_owner";
    expect((await discard(json({ scope: "organisation" }))).status).toBe(200);
    expect(rpc).toHaveBeenCalledWith("discard_shared_knowledge_drafts", { p_organisation_id: ORG });
  });
  it("needs knowledge.edit; validates the scope", async () => {
    for (const r of ["receptionist", "dentist", "admin_staff"] as Role[]) { role = r; expect((await discard(empty())).status, r).toBe(403); }
    role = "organisation_owner";
    expect((await discard(json({ scope: "everything" }))).status).toBe(422);
    rpc.mockResolvedValue({ data: null, error: { code: "42501", message: "no" } });
    expect((await discard(empty())).status).toBe(403);
  });
});

// ============================================================================ test your AI (unchanged behaviour)
describe("POST /api/knowledge/test", () => {
  const chat = (extra: object = {}) => json({ messages: [{ role: "user", content: "How much is a check-up?" }], ...extra });

  it("needs knowledge.edit, runs one turn for the session's practice and ignores any practice id sent", async () => {
    const res = await testAi(chat({ practiceId: OTHER_PRACTICE, practice_id: OTHER_PRACTICE, preview: true }));
    expect(res.status).toBe(200);
    expect(requirePracticeContext).toHaveBeenCalledWith({ permission: "knowledge.edit" });
    expect(runTestTurn).toHaveBeenCalledWith(expect.objectContaining({ practiceId: PRACTICE, preview: true }));
    expect(JSON.stringify(runTestTurn.mock.calls[0])).not.toContain(OTHER_PRACTICE);
  });
  it("validates the request: the last message must be from the patient", async () => {
    expect((await testAi(json({ messages: [{ role: "assistant", content: "x" }] }))).status).toBe(422);
    expect((await testAi(json({}))).status).toBe(422);
    expect(runTestTurn).not.toHaveBeenCalled();
  });
  it("roles without knowledge.edit are refused, signed-out is 401, and it is rate limited", async () => {
    role = "receptionist";
    expect((await testAi(chat())).status).toBe(403);
    role = "organisation_owner";
    for (let i = 0; i < 30; i++) expect((await testAi(chat())).status).toBe(200);
    expect((await testAi(chat())).status).toBe(429);
    signedOut();
    expect((await testAi(chat())).status).toBe(401);
  });
});
