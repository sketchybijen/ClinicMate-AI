import { describe, expect, it } from "vitest";
import { assistantUse, resolveForAssistant, scopeRank, REASON_LABELS, type ResolvableItem } from "@/lib/knowledge/resolve";

const TODAY = "2026-12-02";
const item = (over: Partial<ResolvableItem> & { id: string }): ResolvableItem => ({
  practiceId: "p1", locationId: null, category: "faqs", aiHandling: "answer", slot: null, overridesItemId: null, status: "published",
  aiVisible: true, effectiveFrom: null, expiresOn: null, clinicallyReviewedOn: null, ...over,
});
const use = (i: ResolvableItem, all: ResolvableItem[] = [i], locationId: string | null = null) => assistantUse(i, { today: TODAY, locationId, all });

describe("assistantUse: why the assistant is not using an item", () => {
  it("uses a published, visible, in-date item", () => {
    expect(use(item({ id: "a" }))).toEqual({ using: true });
  });

  it.each([
    ["draft", { status: "draft" as const }, "draft"],
    ["archived", { status: "archived" as const }, "archived"],
    ["staff only", { aiVisible: false }, "staff_only"],
    ["not yet in effect", { effectiveFrom: "2026-12-03" }, "not_yet_effective"],
    ["expired", { expiresOn: "2026-12-01" }, "expired"],
    ["not offered (service)", { isActive: false }, "inactive"],
  ])("%s", (_label, over, reason) => {
    expect(use(item({ id: "a", ...over }))).toEqual({ using: false, reason });
  });

  it("date windows are inclusive on both ends", () => {
    expect(use(item({ id: "a", effectiveFrom: TODAY }))).toEqual({ using: true });
    expect(use(item({ id: "a", expiresOn: TODAY }))).toEqual({ using: true });
  });

  it("quote-only wording needs a clinical review, answer-type wording does not", () => {
    expect(use(item({ id: "a", category: "aftercare", aiHandling: "quote_only" }))).toEqual({ using: false, reason: "awaiting_clinical_review" });
    expect(use(item({ id: "a", category: "aftercare", aiHandling: "quote_only", clinicallyReviewedOn: "2026-11-01" }))).toEqual({ using: true });
    expect(use(item({ id: "a", clinicallyReviewedOn: null }))).toEqual({ using: true });
  });

  it("checks the status before the review, so a draft is reported as a draft", () => {
    expect(use(item({ id: "a", category: "aftercare", aiHandling: "quote_only", status: "draft" }))).toEqual({ using: false, reason: "draft" });
  });

  it("has a plain-language label for every reason", () => {
    for (const r of ["draft", "archived", "staff_only", "not_yet_effective", "expired", "awaiting_clinical_review", "overridden", "inactive", "other_location"] as const) {
      expect(REASON_LABELS[r].length).toBeGreaterThan(3);
    }
  });
});

describe("locations", () => {
  it("a location item applies only at its location", () => {
    const here = item({ id: "a", locationId: "L1" });
    expect(use(here, [here], "L1")).toEqual({ using: true });
    expect(use(here, [here], "L2")).toEqual({ using: false, reason: "other_location" });
    // with no location context (null) location items do not apply; with none specified (undefined) each is judged at its own location
    expect(use(here, [here], null)).toEqual({ using: false, reason: "other_location" });
    expect(assistantUse(here, { today: TODAY, all: [here] })).toEqual({ using: true });   // undefined: judged at its own location
  });

  it("practice-wide and organisation-shared items apply at every location", () => {
    const wide = item({ id: "a" });
    const shared = item({ id: "b", practiceId: null });
    for (const loc of ["L1", "L2", null]) {
      expect(use(wide, [wide, shared], loc)).toEqual({ using: true });
      expect(use(shared, [wide, shared], loc)).toEqual({ using: true });
    }
  });
});

describe("overrides", () => {
  const shared = item({ id: "shared", practiceId: null, category: "policies", slot: "cancellation_policy" });
  const practice = item({ id: "practice", category: "policies", slot: "cancellation_policy" });
  const location = item({ id: "location", locationId: "L1", category: "policies", slot: "cancellation_policy" });

  it("scope rank: location > practice > organisation", () => {
    expect([scopeRank(shared), scopeRank(practice), scopeRank(location)]).toEqual([1, 2, 3]);
  });

  it("a narrower item with the same slot and category replaces the broader one", () => {
    const all = [shared, practice, location];
    expect(use(shared, all, "L1")).toEqual({ using: false, reason: "overridden" });
    expect(use(practice, all, "L1")).toEqual({ using: false, reason: "overridden" });
    expect(use(location, all, "L1")).toEqual({ using: true });
    // at another location the location item does not apply, so the practice item wins
    expect(use(practice, all, "L2")).toEqual({ using: true });
    expect(use(shared, all, "L2")).toEqual({ using: false, reason: "overridden" });
  });

  it("an override only counts when the overriding item is itself usable", () => {
    for (const broken of [{ status: "draft" as const }, { aiVisible: false }, { expiresOn: "2020-01-01" }, { status: "archived" as const }]) {
      const all = [shared, practice, { ...location, ...broken }];
      expect(use(practice, all, "L1")).toEqual({ using: true });
    }
  });

  it("a same-scope item with the same slot does not override (the database allows one per scope)", () => {
    const twin = item({ id: "twin", category: "policies", slot: "cancellation_policy" });
    expect(use(practice, [practice, twin])).toEqual({ using: true });
  });

  it("slots in different categories do not interact", () => {
    const other = item({ id: "other", locationId: "L1", category: "payment_options", slot: "cancellation_policy" });
    expect(use(practice, [practice, other], "L1")).toEqual({ using: true });
  });

  it("an explicit overridesItemId replaces the target even without a slot", () => {
    const base = item({ id: "faq-wide" });
    const ovr = item({ id: "faq-loc", locationId: "L1", overridesItemId: "faq-wide" });
    expect(use(base, [base, ovr], "L1")).toEqual({ using: false, reason: "overridden" });
    expect(use(base, [base, ovr], "L2")).toEqual({ using: true });
  });

  it("an item of another practice never overrides this practice's item", () => {
    const foreign = item({ id: "foreign", practiceId: "p2", category: "policies", slot: "cancellation_policy", locationId: "L1" });
    expect(use(practice, [practice, foreign], "L1")).toEqual({ using: true });
  });
});

describe("resolveForAssistant", () => {
  it("keeps exactly the usable items, in order", () => {
    const items = [
      item({ id: "1" }), item({ id: "2", status: "draft" }), item({ id: "3", aiVisible: false }),
      item({ id: "4", category: "aftercare", aiHandling: "quote_only" }), item({ id: "5", category: "aftercare", aiHandling: "quote_only", clinicallyReviewedOn: "2026-11-30" }),
      item({ id: "6", expiresOn: "2020-01-01" }), item({ id: "7" }),
    ];
    expect(resolveForAssistant(items, { today: TODAY, locationId: null }).map((i) => i.id)).toEqual(["1", "5", "7"]);
  });
});
