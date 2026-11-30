import { describe, expect, it } from "vitest";
import {
  businessNameSchema, discardSchema, itemCreateSchema, itemPatchSchema, locationCreateSchema, locationPatchSchema, publishSchema,
  restoreSchema, serviceCreateSchema, servicePatchSchema, testChatSchema,
} from "@/lib/validation/knowledge";
import { ITEM_DRAFT_MAP, LOCATION_DRAFT_MAP, SERVICE_DRAFT_MAP, camelKeys, isPending, mapKeys, withDraft } from "@/lib/knowledge/columns";
import { validateKnowledge, type EffectiveKnowledge } from "@/lib/knowledge/validate";
import { buildEffective, buildOverview, pendingCounts, type Can, type RawKnowledge, type Row } from "@/lib/knowledge/build";

const TODAY = "2026-12-02";
const UUID = "3f2b8c1e-5a4d-4e6f-9b7a-1c2d3e4f5a6b";

describe("item schemas", () => {
  const base = { scope: "practice", category: "faqs", title: " Do you take walk-ins? ", body: "Yes, subject to availability." };

  it("accepts an item, trims text, turns blanks into null and strips anything the client must not choose", () => {
    const r = itemCreateSchema.parse({ ...base, keywords: "", practice_id: "x", organisation_id: "x", status: "published", version_no: 9, clinically_reviewed_on: "2026-01-01", draft: { a: 1 } });
    expect(r).toMatchObject({ title: "Do you take walk-ins?", keywords: null, scope: "practice" });
    for (const k of ["practice_id", "organisation_id", "status", "version_no", "clinically_reviewed_on", "draft"]) expect(r).not.toHaveProperty(k);
  });

  it("requires a title, a body and a sensible category and slot", () => {
    expect(itemCreateSchema.safeParse({ ...base, title: " " }).success).toBe(false);
    expect(itemCreateSchema.safeParse({ ...base, body: "" }).success).toBe(false);
    expect(itemCreateSchema.safeParse({ ...base, body: "x".repeat(4001) }).success).toBe(false);
    expect(itemCreateSchema.safeParse({ ...base, category: "Not A Category!" }).success).toBe(false);
    expect(itemCreateSchema.safeParse({ ...base, slot: "Cancellation Policy" }).success).toBe(false);
    expect(itemCreateSchema.safeParse({ ...base, slot: "cancellation_policy" }).success).toBe(true);
  });

  it("scope rules: a location item names a location; others must not", () => {
    expect(itemCreateSchema.safeParse({ ...base, scope: "location" }).success).toBe(false);
    expect(itemCreateSchema.safeParse({ ...base, scope: "location", locationId: UUID }).success).toBe(true);
    expect(itemCreateSchema.safeParse({ ...base, scope: "practice", locationId: UUID }).success).toBe(false);
    expect(itemCreateSchema.safeParse({ ...base, scope: "organisation" }).success).toBe(true);
    expect(itemCreateSchema.safeParse({ ...base, scope: "galaxy" }).success).toBe(false);
  });

  it("dates: valid ISO dates, blank = none, expiry not before the effective date", () => {
    expect(itemCreateSchema.parse({ ...base, effectiveFrom: "", expiresOn: "2026-12-31" })).toMatchObject({ effectiveFrom: null, expiresOn: "2026-12-31" });
    expect(itemCreateSchema.safeParse({ ...base, effectiveFrom: "2026-12-31", expiresOn: "2026-01-01" }).success).toBe(false);
    expect(itemCreateSchema.safeParse({ ...base, expiresOn: "31/12/2026" }).success).toBe(false);
    expect(itemCreateSchema.safeParse({ ...base, effectiveFrom: "2026-06-01", expiresOn: "2026-06-01" }).success).toBe(true);
  });

  it("limits structured data size", () => {
    expect(itemCreateSchema.safeParse({ ...base, data: { role: "Hygienist" } }).success).toBe(true);
    expect(itemCreateSchema.safeParse({ ...base, data: { x: "y".repeat(5000) } }).success).toBe(false);
  });

  it("patches need at least one field, accept aiVisible, and keep date order", () => {
    expect(itemPatchSchema.safeParse({}).success).toBe(false);
    expect(itemPatchSchema.parse({ aiVisible: false })).toEqual({ aiVisible: false });
    expect(itemPatchSchema.safeParse({ effectiveFrom: "2026-12-31", expiresOn: "2026-01-01" }).success).toBe(false);
    const r = itemPatchSchema.parse({ title: "New", scope: "organisation", category: "policies", status: "published", practice_id: "x" });
    expect(r).toEqual({ title: "New" });
  });
});

describe("service schemas", () => {
  it("accepts a service with the new controls and rejects bad prices, durations and dates", () => {
    const ok = serviceCreateSchema.parse({ name: " Routine Check-up ", category: "", priceCents: 5500, durationMinutes: 20, aiVisible: false, effectiveFrom: "2026-01-01", locationId: UUID });
    expect(ok).toMatchObject({ name: "Routine Check-up", category: null, priceCents: 5500, aiVisible: false, locationId: UUID });
    expect(serviceCreateSchema.safeParse({ name: "" }).success).toBe(false);
    expect(serviceCreateSchema.safeParse({ name: "x", priceCents: -1 }).success).toBe(false);
    expect(serviceCreateSchema.safeParse({ name: "x", priceCents: 35.5 }).success).toBe(false);
    expect(serviceCreateSchema.safeParse({ name: "x", durationMinutes: 2 }).success).toBe(false);
    expect(serviceCreateSchema.safeParse({ name: "x", effectiveFrom: "2026-12-31", expiresOn: "2026-01-01" }).success).toBe(false);
    expect(serviceCreateSchema.parse({ name: "x", priceCents: null }).priceCents).toBeNull();
  });
  it("patches cannot change scope fields and need a field", () => {
    expect(servicePatchSchema.safeParse({}).success).toBe(false);
    expect(servicePatchSchema.parse({ priceCents: 6000, locationId: UUID, practice_id: "x", status: "published" })).toEqual({ priceCents: 6000 });
  });
});

describe("location, name, publish and restore schemas", () => {
  it("normalises a UK postcode and phone, validates opening hours", () => {
    const r = locationCreateSchema.parse({ name: "North", addressLine1: "9 North Rd", city: "Leeds", postcode: "ls29ab", phone: "0113 496 0000", openingHours: { mon: { open: "09:00", close: "17:00" } } });
    expect(r.postcode).toBe("LS2 9AB");
    expect(r.phone).toMatch(/^\+44/);
    expect(locationCreateSchema.safeParse({ name: "North", postcode: "nope" }).success).toBe(false);
    expect(locationCreateSchema.safeParse({ name: "North", phone: "+1 202 555 0123" }).success).toBe(false);
    expect(locationCreateSchema.safeParse({ name: "North", openingHours: { mon: { open: "18:00", close: "09:00" } } }).success).toBe(false);
    expect(locationCreateSchema.safeParse({ name: "" }).success).toBe(false);
    expect(locationCreateSchema.safeParse({ name: "North", email: "bad" }).success).toBe(false);
    expect(locationCreateSchema.parse({ name: "North" })).toEqual({ name: "North" });
  });
  it("location patches need a field and cannot change the practice or primary flag", () => {
    expect(locationPatchSchema.safeParse({}).success).toBe(false);
    expect(locationPatchSchema.parse({ isActive: false, practice_id: "x", is_primary: true })).toEqual({ isActive: false });
  });
  it("practice name", () => {
    expect(businessNameSchema.parse({ name: " Elm Street Dental " }).name).toBe("Elm Street Dental");
    expect(businessNameSchema.safeParse({ name: "" }).success).toBe(false);
  });
  it("publish and discard default to the practice scope; notes are trimmed and limited", () => {
    expect(publishSchema.parse({})).toEqual({ scope: "practice" });
    expect(publishSchema.parse({ scope: "organisation", note: " Spring prices " })).toEqual({ scope: "organisation", note: "Spring prices" });
    expect(publishSchema.safeParse({ note: "x".repeat(301) }).success).toBe(false);
    expect(publishSchema.safeParse({ scope: "location" }).success).toBe(false);
    expect(discardSchema.parse({})).toEqual({ scope: "practice" });
  });
  it("restore needs a positive integer version", () => {
    expect(restoreSchema.parse({ versionNo: 2 })).toEqual({ versionNo: 2 });
    for (const bad of [0, -1, 1.5, "2", undefined]) expect(restoreSchema.safeParse({ versionNo: bad }).success).toBe(false);
  });
  it("test-chat request: the last message must be from the patient", () => {
    expect(testChatSchema.safeParse({ messages: [{ role: "user", content: "Hi" }] }).success).toBe(true);
    expect(testChatSchema.safeParse({ messages: [{ role: "assistant", content: "Hi" }] }).success).toBe(false);
    expect(testChatSchema.safeParse({ messages: [] }).success).toBe(false);
    expect(testChatSchema.safeParse({ messages: [{ role: "user", content: "Hi" }], preview: true, collected: { a: 1 } }).success).toBe(true);
  });
});

describe("draft columns", () => {
  it("maps API fields to columns and drops anything unknown", () => {
    expect(mapKeys({ title: "T", effectiveFrom: "2026-01-01", aiVisible: false, status: "published", practice_id: "x" }, ITEM_DRAFT_MAP)).toEqual({ title: "T", effective_from: "2026-01-01" });
    expect(mapKeys({ priceCents: 5500, isActive: false, locationId: UUID }, SERVICE_DRAFT_MAP)).toEqual({ price_cents: 5500, is_active: false });
    expect(mapKeys({ postcode: "LS1 4AB", openingHours: {}, name: "x" }, LOCATION_DRAFT_MAP)).toEqual({ postcode: "LS1 4AB", opening_hours: {} });
    expect(mapKeys({ title: undefined }, ITEM_DRAFT_MAP)).toEqual({});
  });
  it("never lets a client write a live-only or protected column through the draft maps", () => {
    const columns = [...Object.values(ITEM_DRAFT_MAP), ...Object.values(SERVICE_DRAFT_MAP), ...Object.values(LOCATION_DRAFT_MAP)];
    for (const forbidden of ["status", "practice_id", "organisation_id", "version_no", "published_at", "clinically_reviewed_on", "ai_visible", "is_primary", "location_id", "slot", "category"]) {
      if (forbidden === "category") continue;               // services have a free-text `category` field (a label), items do not
      expect(columns, forbidden).not.toContain(forbidden);
    }
    expect(Object.values(ITEM_DRAFT_MAP)).not.toContain("category");
  });
  it("overlays a pending draft and reports what is pending", () => {
    expect(withDraft({ a: 1, b: 2, draft: { b: 3 } } as { a: number; b: number; draft: Record<string, unknown> | null })).toMatchObject({ a: 1, b: 3 });
    expect(isPending({ status: "published", draft: null })).toBe(false);
    expect(isPending({ status: "published", draft: { title: "x" } })).toBe(true);
    expect(isPending({ status: "draft", draft: null })).toBe(true);
    expect(isPending({ status: "archived", draft: { title: "x" } })).toBe(false);
    expect(camelKeys({ effective_from: "x", ai_visible: true })).toEqual({ effectiveFrom: "x", aiVisible: true });
    expect(camelKeys(null)).toEqual({});
  });
});

// ---------------------------------------------------------------------------------------------
// builders and validator
// ---------------------------------------------------------------------------------------------
const CATEGORIES: Row[] = [
  { key: "faqs", label: "FAQs", description: "d", ai_handling: "answer", sort_order: 7 },
  { key: "policies", label: "Policies", description: "d", ai_handling: "answer", sort_order: 8 },
  { key: "aftercare", label: "Aftercare", description: "d", ai_handling: "quote_only", sort_order: 9 },
  { key: "promotions", label: "Promotions", description: "d", ai_handling: "answer", sort_order: 12 },
];
const PRACTICE_ID = "11111111-1111-4111-8111-111111111111";
const ORG_ID = "22222222-2222-4222-8222-222222222222";
const LOC1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const LOC2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const item = (over: Row = {}): Row => ({
  id: "i-1", organisation_id: ORG_ID, practice_id: PRACTICE_ID, location_id: null, category: "faqs", slot: null, overrides_item_id: null,
  title: "Do you take walk-ins?", body: "Yes, subject to availability.", keywords: null, data: {}, status: "published", draft: null,
  effective_from: null, expires_on: null, ai_visible: true, sort_order: 0, version_no: 1, published_at: "2026-11-01T00:00:00Z", published_by: "u-1",
  clinically_reviewed_by: null, clinically_reviewed_on: null, created_by: "u-1", updated_by: "u-2", created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-02T00:00:00Z", ...over,
});
const service = (over: Row = {}): Row => ({
  id: "s-1", practice_id: PRACTICE_ID, location_id: null, overrides_service_id: null, name: "Routine Check-up", category: null, description: null,
  price_cents: 5500, price_is_from: false, duration_minutes: 20, additional_info: null, keywords: null, is_active: true, sort_order: 0, status: "published", draft: null,
  effective_from: null, expires_on: null, ai_visible: true, version_no: 1, published_at: "2026-11-01T00:00:00Z", created_by: "u-1", updated_by: null,
  created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z", ...over,
});
const location = (over: Row = {}): Row => ({
  id: LOC1, name: "Elm Street", is_primary: true, is_active: true, address_line1: "1 Elm Street", address_line2: null, city: "Leeds", postcode: "LS1 4AB",
  phone: "+441132000000", email: null, website: null, opening_hours: { mon: { open: "09:00", close: "17:00" } }, draft: null, version_no: 1, published_at: "2026-11-01T00:00:00Z", ...over,
});
const raw = (over: Partial<RawKnowledge> = {}): RawKnowledge => ({
  practice: { id: PRACTICE_ID, organisation_id: ORG_ID, name: "Elm Street Dental" },
  settings: { draft: null, knowledge_version: 3, knowledge_published_at: "2026-11-01T00:00:00Z" },
  categories: CATEGORIES, locations: [location()], items: [item()], services: [service()], publications: [],
  names: { "u-1": "Una Owner", "u-2": "Max Manager" }, ...over,
});
const CAN: Can = { edit: true, publish: true, clinicalReview: false, editShared: false, manageLocations: true };
const overview = (r = raw(), can = CAN) => buildOverview(r, { can, today: TODAY });

describe("buildOverview", () => {
  it("returns live values, no pending block for an untouched item, names and the assistant verdict", () => {
    const i = overview().items[0];
    expect(i).toMatchObject({ scope: "practice", status: "published", hasPendingChanges: false, pending: null, versionNo: 1, categoryLabel: "FAQs", aiHandling: "answer", inherited: false,
      publishedByName: "Una Owner", createdByName: "Una Owner", updatedByName: "Max Manager", needsClinicalReview: false, assistant: { using: true } });
  });

  it("overlays a draft as `pending` and keeps the live values", () => {
    const i = overview(raw({ items: [item({ draft: { title: "Walk-ins welcome?", expires_on: "2027-01-31" } })] })).items[0];
    expect(i.title).toBe("Do you take walk-ins?");
    expect(i.pending).toMatchObject({ title: "Walk-ins welcome?", body: "Yes, subject to availability.", expiresOn: "2027-01-31" });
    expect(i.hasPendingChanges).toBe(true);
    expect(i).not.toHaveProperty("draft");
  });

  it("a never-published draft is pending, not used by the assistant, and says why", () => {
    const i = overview(raw({ items: [item({ status: "draft", published_at: null, version_no: 0 })] })).items[0];
    expect(i).toMatchObject({ hasPendingChanges: true, assistant: { using: false, reason: "draft" } });
    expect(i.pending).not.toBeNull();
  });

  it("explains why the assistant is not using an item", () => {
    const reasons = (over: Row, now = TODAY) => buildOverview(raw({ items: [item(over)] }), { can: CAN, today: now }).items[0].assistant;
    expect(reasons({ status: "archived" })).toEqual({ using: false, reason: "archived" });
    expect(reasons({ ai_visible: false })).toEqual({ using: false, reason: "staff_only" });
    expect(reasons({ effective_from: "2027-01-01" })).toEqual({ using: false, reason: "not_yet_effective" });
    expect(reasons({ expires_on: "2026-12-01" })).toEqual({ using: false, reason: "expired" });
    expect(reasons({ expires_on: TODAY })).toEqual({ using: true });
    expect(reasons({ category: "aftercare" })).toEqual({ using: false, reason: "awaiting_clinical_review" });
    expect(reasons({ category: "aftercare", clinically_reviewed_on: "2026-11-15" })).toEqual({ using: true });
  });

  it("quote-only wording that is published but unreviewed is flagged for a clinician", () => {
    expect(overview(raw({ items: [item({ category: "aftercare" })] })).items[0].needsClinicalReview).toBe(true);
    expect(overview(raw({ items: [item({ category: "aftercare", status: "draft", published_at: null })] })).items[0].needsClinicalReview).toBe(false);
    expect(overview(raw({ items: [item({ category: "aftercare", clinically_reviewed_on: "2026-11-01", clinically_reviewed_by: "u-1" })] })).items[0])
      .toMatchObject({ needsClinicalReview: false, clinicallyReviewedByName: "Una Owner" });
  });

  it("organisation-shared items are inherited (read-only) unless the viewer is an organisation owner", () => {
    const shared = item({ id: "i-shared", practice_id: null, title: "Group complaints policy" });
    expect(overview(raw({ items: [shared] }), CAN).items[0]).toMatchObject({ scope: "organisation", inherited: true, practiceId: null });
    expect(overview(raw({ items: [shared] }), { ...CAN, editShared: true }).items[0].inherited).toBe(false);
  });

  it("a location item is labelled with its location and a location override replaces the broader item at the main location", () => {
    const broad = item({ id: "i-broad", slot: "cancellation_policy", category: "policies", title: "Cancellation" });
    const narrow = item({ id: "i-narrow", slot: "cancellation_policy", category: "policies", title: "Cancellation (Elm Street)", location_id: LOC1 });
    const [a, b] = overview(raw({ items: [broad, narrow] })).items;
    const byId = Object.fromEntries([a, b].map((i) => [i.id, i]));
    expect(byId["i-narrow"]).toMatchObject({ scope: "location", locationName: "Elm Street", assistant: { using: true } });
    expect(byId["i-broad"].assistant).toEqual({ using: false, reason: "overridden" });
  });

  it("an explicit override names what it replaces", () => {
    const broad = item({ id: "i-broad", title: "Parking" });
    const narrow = item({ id: "i-narrow", title: "Parking at Elm Street", location_id: LOC1, overrides_item_id: "i-broad" });
    const items = overview(raw({ items: [broad, narrow] })).items;
    expect(items.find((i) => i.id === "i-narrow")).toMatchObject({ overridesItemId: "i-broad", overridesTitle: "Parking" });
    expect(items.find((i) => i.id === "i-broad")!.assistant).toEqual({ using: false, reason: "overridden" });
  });

  it("sorts items by category order, then sort order, then title", () => {
    const items = overview(raw({ items: [
      item({ id: "p", category: "policies", title: "A policy" }),
      item({ id: "f2", title: "B question", sort_order: 2 }),
      item({ id: "f1", title: "Z question", sort_order: 1 }),
    ] })).items;
    expect(items.map((i) => i.id)).toEqual(["f1", "f2", "p"]);
  });

  it("services: live and pending values, the assistant verdict and location prices", () => {
    const o = overview(raw({ services: [
      service({ draft: { price_cents: 6000 } }),
      service({ id: "s-2", name: "Hygienist", status: "draft", published_at: null, version_no: 0 }),
      service({ id: "s-3", name: "Old", is_active: false }),
      service({ id: "s-4", name: "Check-up (North)", location_id: LOC2, overrides_service_id: "s-1" }),
    ] }));
    const s = Object.fromEntries(o.services.map((x) => [x.id, x]));
    expect(s["s-1"]).toMatchObject({ priceCents: 5500, hasPendingChanges: true, pending: { priceCents: 6000 }, assistant: { using: true } });
    expect(s["s-2"].assistant).toEqual({ using: false, reason: "draft" });
    expect(s["s-3"].assistant).toEqual({ using: false, reason: "inactive" });
    expect(s["s-4"]).toMatchObject({ locationName: null, overridesServiceId: "s-1" });   // LOC2 is not one of this raw's locations
  });

  it("locations: primary first, pending details from the draft", () => {
    const o = overview(raw({ locations: [location({ id: LOC2, name: "Abbey Road", is_primary: false }), location({ draft: { phone: "+441132999999", opening_hours: {} } })] }));
    expect(o.locations.map((l) => l.name)).toEqual(["Elm Street", "Abbey Road"]);
    expect(o.locations[0]).toMatchObject({ hasPendingChanges: true, pending: { phone: "+441132999999", openingHours: {} } });
    expect(o.locations[1]).toMatchObject({ hasPendingChanges: false, pending: null });
  });

  it("publishing info: version, counts of pending work for each scope, last publications with names", () => {
    const o = overview(raw({
      items: [item({ draft: { title: "x" } }), item({ id: "i-2", status: "draft" }), item({ id: "i-3", practice_id: null, draft: { body: "y" } }), item({ id: "i-4", status: "archived", draft: { body: "z" } })],
      services: [service({ draft: { price_cents: 1 } })],
      locations: [location({ draft: { city: "York" } })],
      settings: { draft: { name: "Elm Dental Studio" }, knowledge_version: 4, knowledge_published_at: "2026-11-05T00:00:00Z" },
      publications: [{ version_no: 4, published_at: "2026-11-05T00:00:00Z", published_by: "u-1", note: "Spring prices", counts: { items: 2 } }],
    }));
    expect(o.practice.pendingName).toBe("Elm Dental Studio");
    expect(o.publish).toMatchObject({ version: 4, pendingPractice: 5, pendingShared: 1 });
    expect(o.publish.recent).toEqual([{ versionNo: 4, publishedAt: "2026-11-05T00:00:00Z", byName: "Una Owner", note: "Spring prices", counts: { items: 2 } }]);
    expect(pendingCounts(raw())).toEqual({ practice: 0, shared: 0 });
  });

  it("passes the viewer's capabilities through", () => {
    expect(overview(raw(), { edit: false, publish: false, clinicalReview: true, editShared: false, manageLocations: false }).can).toEqual({ edit: false, publish: false, clinicalReview: true, editShared: false, manageLocations: false });
  });
});

describe("pre-publish validation", () => {
  const effective = (over: Partial<EffectiveKnowledge> = {}): EffectiveKnowledge => ({ ...buildEffective(raw(), "practice"), ...over });
  const messages = (r: ReturnType<typeof validateKnowledge>) => [...r.errors, ...r.warnings].map((i) => i.message);

  it("passes clean knowledge (with the one friendly nudge that is not a problem)", () => {
    const r = validateKnowledge(effective(), TODAY);
    expect(r.canPublish).toBe(true);
    expect(r.errors).toEqual([]);
  });

  it("blocks on errors", () => {
    const e = buildEffective(raw({
      settings: { draft: { name: " " }, knowledge_version: 1, knowledge_published_at: null },
      items: [item({ title: "", body: "" }), item({ id: "i-9", category: "mystery" }), item({ id: "i-10", effective_from: "2026-12-31", expires_on: "2026-01-01" })],
      services: [service({ name: "", price_cents: -5 }), service({ id: "s-9", effective_from: "2026-12-31", expires_on: "2026-01-01" })],
      locations: [location({ address_line1: null, opening_hours: { mon: { open: "18:00", close: "09:00" } } }), location({ id: LOC2, is_primary: false, postcode: "12345", phone: "+12025550123", email: "bad" })],
    }), "practice");
    const r = validateKnowledge(e, TODAY);
    expect(r.canPublish).toBe(false);
    const text = messages(r).join(" | ");
    for (const expected of ["Enter the practice name", "Give this a title", "Enter the details", "Unknown category", "expiry date must be on or after", "Give the service a name",
      "Price cannot be negative", "The main location needs an address", "Closing time must be after opening", "not a valid UK postcode", "not a valid UK number", "email address is not valid"]) {
      expect(text, expected).toContain(expected);
    }
  });

  it("a non-primary location without an address only warns", () => {
    const r = validateKnowledge(buildEffective(raw({ locations: [location(), location({ id: LOC2, is_primary: false, address_line1: null, name: "Pop-up" })] }), "practice"), TODAY);
    expect(r.canPublish).toBe(true);
    expect(r.warnings.find((w) => w.label === "Pop-up")?.message).toContain("address is incomplete");
  });

  it("applies the pending name and pending details (what would go live), not the live ones", () => {
    const ok = buildEffective(raw({ locations: [location({ address_line1: null, draft: { address_line1: "2 New Road" } })] }), "practice");
    expect(validateKnowledge(ok, TODAY).errors).toEqual([]);
    const blank = buildEffective(raw({ settings: { draft: { name: "" }, knowledge_version: 1, knowledge_published_at: null } }), "practice");
    expect(validateKnowledge(blank, TODAY).errors.map((e) => e.message)).toContain("Enter the practice name.");
  });

  it("warns, without blocking, about things that make the assistant less helpful", () => {
    const r = validateKnowledge(buildEffective(raw({
      items: [item({ category: "aftercare", id: "a-1", title: "After a filling" }), item({ id: "e-1", title: "Spring offer", category: "promotions", expires_on: "2026-12-10" }), item({ id: "e-2", title: "Old offer", category: "promotions", expires_on: "2026-11-01" }), item({ id: "f-1", title: "Short", body: "Yes." })],
      services: [service({ price_cents: null }), service({ id: "s-2", name: "routine check-up" })],
      locations: [location({ opening_hours: {} })],
    }), "practice"), TODAY);
    expect(r.canPublish).toBe(true);
    const text = messages(r).join(" | ");
    for (const expected of ["No opening hours are set", "No price is listed", "same name", "Clinical wording", "Expires on 2026-12-10", "has expired", "very short"]) expect(text, expected).toContain(expected);
  });

  it("warns when there are no FAQs, no services or no active locations", () => {
    const r = validateKnowledge(buildEffective(raw({ items: [], services: [service({ is_active: false })], locations: [location({ is_active: false })] }), "practice"), TODAY);
    const text = messages(r).join(" | ");
    expect(text).toContain("no FAQs");
    expect(text).toContain("No services are switched on");
    expect(text).toContain("No location is switched on");
  });

  it("wording changes to reviewed clinical items warn that the review will be cleared", () => {
    const reviewed = item({ category: "aftercare", clinically_reviewed_on: "2026-11-01", draft: { body: "New wording" } });
    expect(messages(validateKnowledge(buildEffective(raw({ items: [reviewed] }), "practice"), TODAY)).join()).toContain("Clinical wording");
    const untouched = item({ category: "aftercare", clinically_reviewed_on: "2026-11-01" });
    expect(messages(validateKnowledge(buildEffective(raw({ items: [untouched] }), "practice"), TODAY)).join()).not.toContain("Clinical wording");
  });

  it("organisation scope checks only the shared items", () => {
    const e = buildEffective(raw({ items: [item({ id: "sh", practice_id: null, title: "", body: "x" }), item({ id: "p", title: "" })], settings: { draft: { name: "" }, knowledge_version: 0, knowledge_published_at: null } }), "organisation");
    expect(e.items.map((i) => i.id)).toEqual(["sh"]);
    const r = validateKnowledge(e, TODAY);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0].message).toBe("Give this a title");
    expect(r.warnings.map((w) => w.message).join()).not.toContain("FAQs");
  });

  it("archived content is never validated or published", () => {
    const e = buildEffective(raw({ items: [item({ status: "archived", title: "" })], services: [service({ status: "archived", name: "" })] }), "practice");
    expect(e.items).toEqual([]);
    expect(e.services).toEqual([]);
  });
});
