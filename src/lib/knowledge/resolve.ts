/**
 * Which knowledge the assistant may use, and why not. Pure TypeScript twin of the SQL functions
 * public.ai_knowledge_items() and public.ai_services() (migration 15); the Knowledge Centre uses it to
 * show staff "the assistant is / is not using this, because ...", and "Test your AI" uses it to
 * preview unpublished drafts. A test (tests/db/knowledge-v2.test.ts) checks both agree.
 *
 * Rules (all must hold for the assistant to use an item at a location, today):
 *   published; not archived; AI-visible; inside its effective/expiry dates; quote-only wording has
 *   been clinically reviewed; it applies to the location (organisation-shared and practice-wide items
 *   apply everywhere, a location item only to its location); and no narrower item overrides it
 *   (explicitly via overrides, or by sharing its slot and category at a narrower scope).
 */
import type { AssistantUse, AiHandling } from "./dto";

export interface ResolvableItem {
  id: string;
  practiceId: string | null;
  locationId: string | null;
  category: string;
  aiHandling: AiHandling;
  slot: string | null;
  overridesItemId: string | null;
  status: "draft" | "published" | "archived";
  aiVisible: boolean;
  effectiveFrom: string | null;
  expiresOn: string | null;
  clinicallyReviewedOn: string | null;
  /** Services only: false = not currently offered. Items leave this undefined. */
  isActive?: boolean;
}

export const scopeRank = (i: Pick<ResolvableItem, "practiceId" | "locationId">) => (i.locationId ? 3 : i.practiceId ? 2 : 1);

/** Everything except "is it overridden", for ONE item at ONE location. */
function usability(i: ResolvableItem, today: string, locationId: string | null): AssistantUse {
  if (i.status === "archived") return { using: false, reason: "archived" };
  if (i.status === "draft") return { using: false, reason: "draft" };
  if (i.isActive === false) return { using: false, reason: "inactive" };
  if (!i.aiVisible) return { using: false, reason: "staff_only" };
  if (i.effectiveFrom && i.effectiveFrom > today) return { using: false, reason: "not_yet_effective" };
  if (i.expiresOn && i.expiresOn < today) return { using: false, reason: "expired" };
  if (i.aiHandling === "quote_only" && !i.clinicallyReviewedOn) return { using: false, reason: "awaiting_clinical_review" };
  if (i.locationId && i.locationId !== locationId) return { using: false, reason: "other_location" };
  return { using: true };
}

/**
 * Is `item` used by the assistant at `ctx.locationId`?
 *   a location id   the assistant is answering for that site
 *   null            no location context: location items do not apply (what the SQL functions do)
 *   undefined       judge each item at its OWN location (what the Knowledge Centre shows next to an item)
 * `all` must contain every item that could override it (the practice's items plus organisation-shared ones).
 */
export function assistantUse(item: ResolvableItem, ctx: { today: string; locationId?: string | null; all: ResolvableItem[] }): AssistantUse {
  const at = ctx.locationId === undefined ? item.locationId : ctx.locationId;
  const own = usability(item, ctx.today, at);
  if (!own.using) return own;
  const overridden = ctx.all.some((o) => {
    if (o.id === item.id) return false;
    if (!usability(o, ctx.today, at).using) return false;
    if (o.practiceId && item.practiceId && o.practiceId !== item.practiceId) return false;
    if (o.overridesItemId === item.id) return true;
    return Boolean(o.slot && o.slot === item.slot && o.category === item.category && scopeRank(o) > scopeRank(item));
  });
  return overridden ? { using: false, reason: "overridden" } : { using: true };
}

/** The items the assistant uses at a location, in the order given. */
export function resolveForAssistant<T extends ResolvableItem>(items: T[], ctx: { today: string; locationId: string | null }): T[] {
  return items.filter((i) => assistantUse(i, { ...ctx, all: items }).using);
}

export const REASON_LABELS: Record<Exclude<AssistantUse, { using: true }>["reason"], string> = {
  draft: "Not published yet",
  archived: "Archived",
  staff_only: "Hidden from the assistant (staff only)",
  not_yet_effective: "Not in effect yet",
  expired: "Expired",
  awaiting_clinical_review: "Waiting for a clinician to review the wording",
  overridden: "Replaced by a more specific item",
  inactive: "Marked as not currently offered",
  other_location: "Applies to a different location",
};
