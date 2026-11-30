import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  canFor, getItemDto, getLocationDto, getServiceDto, ITEM_COLUMNS, listLocations, listVersions, loadKnowledgeOverview, loadPublishCheck,
  loadRawKnowledge, SERVICE_COLUMNS,
} from "@/lib/database/knowledge";

/**
 * The reads behind the Knowledge Centre, against a recording fake client: every query must be
 * scoped to the session's organisation/practice, no query may read the search vector, and the
 * caller's capabilities must come from their real role.
 */
interface Call { table: string; select?: string; filters: [string, unknown][]; or?: string; in?: [string, unknown[]]; order?: string[]; limit?: number }
const calls: Call[] = [];
let data: Record<string, unknown> = {};

function from(table: string) {
  const c: Call = { table, filters: [] };
  calls.push(c);
  const q: Record<string, unknown> = {};
  q.select = (cols: string) => { c.select = cols; return q; };
  q.eq = (k: string, v: unknown) => { c.filters.push([k, v]); return q; };
  q.or = (s: string) => { c.or = s; return q; };
  q.in = (k: string, v: unknown[]) => { c.in = [k, v]; return q; };
  q.order = (k: string) => { (c.order ??= []).push(k); return q; };
  q.limit = (n: number) => { c.limit = n; return q; };
  const result = () => ({ data: data[table] ?? null, error: null });
  q.single = async () => result();
  q.maybeSingle = async () => result();
  q.then = (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(result()).then(res, rej);
  return q;
}
const db = { from } as never;

const PRACTICE = "11111111-1111-4111-8111-111111111111";
const ORG = "22222222-2222-4222-8222-222222222222";
const ctx = { practiceId: PRACTICE, organisationId: ORG, userId: "user-1" };

const seed = () => {
  data = {
    practices: { id: PRACTICE, organisation_id: ORG, name: "Elm Street Dental" },
    practice_settings: { draft: null, knowledge_version: 2, knowledge_published_at: "2026-11-01T00:00:00Z" },
    knowledge_categories: [
      { key: "faqs", label: "FAQs", description: "d", ai_handling: "answer", sort_order: 7 },
      { key: "aftercare", label: "Aftercare", description: "d", ai_handling: "quote_only", sort_order: 9 },
    ],
    locations: [{ id: "loc-1", name: "Elm Street", is_primary: true, is_active: true, address_line1: "1 Elm St", city: "Leeds", postcode: "LS1 4AB", opening_hours: {}, draft: null, version_no: 1 }],
    knowledge_items: [
      { id: "i-1", organisation_id: ORG, practice_id: PRACTICE, location_id: null, category: "faqs", title: "Walk-ins?", body: "Yes.", status: "published", draft: null, ai_visible: true, sort_order: 0, version_no: 1, published_by: "u-1", created_by: "u-2", updated_by: "u-2", updated_at: "2026-11-02T00:00:00Z", data: {} },
      { id: "i-shared", organisation_id: ORG, practice_id: null, location_id: null, category: "aftercare", title: "Group aftercare", body: "Rinse gently.", status: "published", draft: { body: "x" }, ai_visible: true, sort_order: 0, version_no: 1, updated_at: "2026-11-02T00:00:00Z", data: {} },
    ],
    services: [{ id: "s-1", practice_id: PRACTICE, name: "Check-up", price_cents: 5500, is_active: true, ai_visible: true, status: "published", draft: null, version_no: 1, sort_order: 0, updated_at: "2026-11-02T00:00:00Z" }],
    knowledge_publications: [{ version_no: 2, published_at: "2026-11-01T00:00:00Z", published_by: "u-1", note: "First", counts: { items: 1 } }],
    users: [{ id: "u-1", full_name: "Una Owner", email: "una@example.com" }, { id: "u-2", full_name: null, email: "max@example.com" }],
    organisation_members: null, practice_members: null,
  };
};

beforeEach(() => { calls.length = 0; seed(); });
const callsFor = (table: string) => calls.filter((c) => c.table === table);

describe("loadRawKnowledge", () => {
  it("scopes every read to the session's practice and organisation", async () => {
    await loadRawKnowledge(db, ctx);
    expect(callsFor("practices")[0].filters).toEqual([["id", PRACTICE]]);
    expect(callsFor("practice_settings")[0].filters).toEqual([["practice_id", PRACTICE]]);
    expect(callsFor("locations")[0].filters).toEqual([["practice_id", PRACTICE]]);
    expect(callsFor("services")[0].filters).toEqual([["practice_id", PRACTICE]]);
    expect(callsFor("knowledge_publications")[0].filters).toEqual([["practice_id", PRACTICE]]);
    const items = callsFor("knowledge_items")[0];
    expect(items.filters).toEqual([["organisation_id", ORG]]);
    expect(items.or).toBe(`practice_id.eq.${PRACTICE},practice_id.is.null`);   // this practice's items plus the group's shared ones, never another practice's
  });

  it("never selects the full-text search vector", async () => {
    await loadRawKnowledge(db, ctx);
    for (const c of calls) expect(c.select ?? "", c.table).not.toContain("search");
    expect(ITEM_COLUMNS.split(", ")).not.toContain("search");
    expect(SERVICE_COLUMNS.split(", ")).not.toContain("search");
  });

  it("looks up display names once for everyone who created, edited, published or reviewed anything", async () => {
    const raw = await loadRawKnowledge(db, ctx);
    const lookups = callsFor("users");
    expect(lookups).toHaveLength(1);
    expect([...(lookups[0].in![1] as string[])].sort()).toEqual(["u-1", "u-2"]);
    expect(raw.names).toEqual({ "u-1": "Una Owner", "u-2": "max@example.com" });
  });

  it("skips the name lookup when there is nobody to look up", async () => {
    data.knowledge_items = []; data.services = []; data.knowledge_publications = [];
    await loadRawKnowledge(db, ctx);
    expect(callsFor("users")).toHaveLength(0);
  });
});

describe("capabilities come from the real role", () => {
  it("canFor matches the permission matrix", () => {
    expect(canFor("organisation_owner")).toEqual({ edit: true, publish: true, clinicalReview: true, editShared: true, manageLocations: true });
    expect(canFor("practice_manager")).toEqual({ edit: true, publish: true, clinicalReview: false, editShared: false, manageLocations: true });
    expect(canFor("dentist")).toEqual({ edit: false, publish: false, clinicalReview: true, editShared: false, manageLocations: false });
    expect(canFor("receptionist")).toEqual({ edit: false, publish: false, clinicalReview: false, editShared: false, manageLocations: false });
    expect(canFor("admin_staff")).toEqual({ edit: false, publish: false, clinicalReview: false, editShared: false, manageLocations: false });
  });

  it("uses the role it is given, without extra queries", async () => {
    const o = await loadKnowledgeOverview(db, { ...ctx, role: "dentist" });
    expect(o.can.clinicalReview).toBe(true);
    expect(callsFor("organisation_members")).toHaveLength(0);
    expect(callsFor("practice_members")).toHaveLength(0);
  });

  it("derives the role from the caller's own memberships when none is given (organisation ownership wins)", async () => {
    data.organisation_members = { role: "organisation_owner" };
    data.practice_members = { role: "receptionist" };
    const o = await loadKnowledgeOverview(db, ctx);
    expect(o.can.editShared).toBe(true);
    expect(callsFor("organisation_members")[0].filters).toEqual([["organisation_id", ORG], ["user_id", "user-1"]]);
    expect(callsFor("practice_members")[0].filters).toEqual([["practice_id", PRACTICE], ["user_id", "user-1"], ["status", "active"]]);

    data.organisation_members = null;
    expect((await loadKnowledgeOverview(db, ctx)).can).toEqual(canFor("receptionist"));
  });

  it("someone with no membership can do nothing", async () => {
    const o = await loadKnowledgeOverview(db, ctx);
    expect(o.can).toEqual({ edit: false, publish: false, clinicalReview: false, editShared: false, manageLocations: false });
  });

  it("ignores an unknown role value", async () => {
    data.practice_members = { role: "superuser" };
    expect((await loadKnowledgeOverview(db, ctx)).can.edit).toBe(false);
  });
});

describe("overview and single-entity reads", () => {
  it("builds the overview from the rows: shared items inherited, review needed, names resolved", async () => {
    const o = await loadKnowledgeOverview(db, { ...ctx, role: "practice_manager" });
    expect(o.practice).toMatchObject({ id: PRACTICE, organisationId: ORG, name: "Elm Street Dental" });
    expect(o.items.map((i) => i.id)).toEqual(["i-1", "i-shared"]);
    expect(o.items.find((i) => i.id === "i-shared")).toMatchObject({ scope: "organisation", inherited: true, needsClinicalReview: true, hasPendingChanges: true });
    expect(o.items.find((i) => i.id === "i-1")).toMatchObject({ publishedByName: "Una Owner", createdByName: "max@example.com" });
    expect(o.publish).toMatchObject({ version: 2, pendingPractice: 0, pendingShared: 1 });
    expect(o.services[0]).toMatchObject({ name: "Check-up", priceCents: 5500 });
  });

  it("getItemDto / getServiceDto find by id and return null for anything not in this practice's overview", async () => {
    expect((await getItemDto(db, { ...ctx, role: "practice_manager" }, "i-1"))?.title).toBe("Walk-ins?");
    expect(await getItemDto(db, { ...ctx, role: "practice_manager" }, "someone-elses")).toBeNull();
    expect((await getServiceDto(db, { ...ctx, role: "practice_manager" }, "s-1"))?.name).toBe("Check-up");
    expect(await getServiceDto(db, { ...ctx, role: "practice_manager" }, "nope")).toBeNull();
  });

  it("locations are read for the practice only, main location first", async () => {
    data.locations = [{ id: "b", name: "Abbey", is_primary: false, is_active: true, opening_hours: {}, draft: null, version_no: 1 }, { id: "a", name: "Zed", is_primary: true, is_active: true, opening_hours: {}, draft: { city: "York" }, version_no: 1 }];
    const list = await listLocations(db, PRACTICE);
    expect(list.map((l) => l.id)).toEqual(["a", "b"]);
    expect(list[0].pending).toEqual({ city: "York" });
    expect(callsFor("locations")[0].filters).toEqual([["practice_id", PRACTICE]]);
    expect((await getLocationDto(db, PRACTICE, "b"))?.name).toBe("Abbey");
    expect(await getLocationDto(db, PRACTICE, "zzz")).toBeNull();
  });
});

describe("listVersions", () => {
  it("filters by entity, newest first, with who published each version", async () => {
    data.knowledge_versions = [
      { version_no: 2, created_at: "2026-11-05T00:00:00Z", created_by: "u-1", change_note: "Spring prices", snapshot: { title: "B" } },
      { version_no: 1, created_at: "2026-11-01T00:00:00Z", created_by: null, change_note: null, snapshot: { title: "A" } },
    ];
    const v = await listVersions(db, "item", "i-1");
    expect(v).toEqual([
      { versionNo: 2, createdAt: "2026-11-05T00:00:00Z", createdByName: "Una Owner", changeNote: "Spring prices", snapshot: { title: "B" } },
      { versionNo: 1, createdAt: "2026-11-01T00:00:00Z", createdByName: null, changeNote: null, snapshot: { title: "A" } },
    ]);
    const c = callsFor("knowledge_versions")[0];
    expect(c.filters).toEqual([["entity_type", "item"], ["entity_id", "i-1"]]);
    expect(c.order).toEqual(["version_no"]);
  });
  it("returns an empty list when there is no history", async () => {
    data.knowledge_versions = [];
    expect(await listVersions(db, "service", "s-1")).toEqual([]);
  });
});

describe("loadPublishCheck", () => {
  it("counts and validates only the requested scope", async () => {
    const practice = await loadPublishCheck(db, ctx, "practice");
    expect(practice.pending).toBe(0);
    expect(practice.check.canPublish).toBe(true);
    const shared = await loadPublishCheck(db, ctx, "organisation");
    expect(shared.pending).toBe(1);
    expect(shared.check.warnings.map((w) => w.message).join()).toContain("Clinical wording");
  });
  it("reports validation errors for what would go live", async () => {
    (data.knowledge_items as { draft: unknown }[])[0].draft = { title: "" };
    const r = await loadPublishCheck(db, ctx, "practice");
    expect(r.pending).toBe(1);
    expect(r.check.canPublish).toBe(false);
    expect(r.check.errors.map((e) => e.message)).toContain("Give this a title");
  });
});
