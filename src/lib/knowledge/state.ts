import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { toView } from "@/lib/api/knowledge-crud";
import { LOCATION_COLUMNS as LOCATION_COLS, primaryLocationQuery } from "@/lib/practice/locations";
import { BUSINESS_MAP, POLICY_MAP, isPending } from "./columns";
import type { EffectiveKnowledge } from "./validate";

/**
 * Everything the Knowledge Centre screen needs, in one read under the caller's RLS:
 * the practice's information as it WOULD be if published now (live values with pending drafts applied),
 * plus what is waiting to be published.
 */
type Row = { id: string; status: string; draft: Record<string, unknown> | null; updated_at: string } & Record<string, unknown>;
type SettingsDraft = { business?: Record<string, unknown>; policies?: Record<string, unknown> } | null;

const PRACTICE_COLS = "name, updated_at";
const SETTINGS_COLS = "cancellation_policy, deposit_policy, late_arrival_policy, refund_policy, payment_methods, appointment_preparation, booking_instructions, greeting_message, parking_directions, draft, knowledge_version, knowledge_published_at, updated_at";

const invert = (m: Record<string, string>) => Object.fromEntries(Object.entries(m).map(([camel, snake]) => [snake, camel]));
const BUSINESS_BY_COLUMN = invert(BUSINESS_MAP);
const POLICY_BY_COLUMN = invert(POLICY_MAP);

export async function loadKnowledgeState(supabase: SupabaseClient, practiceId: string) {
  const [practice, location, settings, services, faqs, entries] = await Promise.all([
    supabase.from("practices").select(PRACTICE_COLS).eq("id", practiceId).single(),
    primaryLocationQuery(supabase, practiceId, `${LOCATION_COLS}, updated_at`),
    supabase.from("practice_settings").select(SETTINGS_COLS).eq("practice_id", practiceId).single(),
    supabase.from("services").select("*").eq("practice_id", practiceId).order("sort_order").order("created_at"),
    supabase.from("faqs").select("*").eq("practice_id", practiceId).order("sort_order").order("created_at"),
    supabase.from("knowledge_entries").select("*").eq("practice_id", practiceId).order("sort_order").order("created_at"),
  ]);
  for (const r of [practice, location, settings, services, faqs, entries]) if (r.error) throw r.error;

  // Name belongs to the practice; address, contact details and opening hours to its primary location.
  const loc = location.data as unknown as Record<string, unknown>;
  const s = { ...(practice.data as Record<string, unknown>), ...loc, updated_at: [practice.data?.updated_at, loc.updated_at].filter(Boolean).sort().at(-1) };
  const st = settings.data as Record<string, unknown> & { draft: SettingsDraft };
  const draft = st.draft ?? null;

  // Live values, overlaid with the practice-level draft (stored under business / policies).
  const business: Record<string, unknown> = { ...s };
  const policies: Record<string, unknown> = {};
  for (const col of Object.keys(POLICY_BY_COLUMN)) policies[col] = st[col] ?? null;
  business.parking_directions = st.parking_directions ?? null;
  Object.assign(business, draft?.business ?? {});
  Object.assign(policies, draft?.policies ?? {});

  const toCamel = (obj: Record<string, unknown>, by: Record<string, string>) => Object.fromEntries(Object.entries(obj).filter(([k]) => k in by).map(([k, v]) => [by[k], v ?? null]));

  const serviceRows = (services.data ?? []) as Row[];
  const faqRows = (faqs.data ?? []) as Row[];
  const entryRows = (entries.data ?? []) as Row[];
  const hasPendingBusiness = draft != null && (Object.keys(draft.business ?? {}).length > 0 || Object.keys(draft.policies ?? {}).length > 0);
  const pending = { services: serviceRows.filter(isPending).length, faqs: faqRows.filter(isPending).length, entries: entryRows.filter(isPending).length, businessAndPolicies: hasPendingBusiness };

  const stamps = [s.updated_at, st.updated_at, ...serviceRows.map((r) => r.updated_at), ...faqRows.map((r) => r.updated_at), ...entryRows.map((r) => r.updated_at)].filter(Boolean) as string[];

  const effective: EffectiveKnowledge = {
    business: business as EffectiveKnowledge["business"],
    services: serviceRows.map((r) => ({ ...r, ...(r.draft ?? {}) })) as unknown as EffectiveKnowledge["services"],
    faqs: faqRows.map((r) => ({ ...r, ...(r.draft ?? {}) })) as unknown as EffectiveKnowledge["faqs"],
    entries: entryRows.map((r) => ({ ...r, ...(r.draft ?? {}) })) as unknown as EffectiveKnowledge["entries"],
  };

  return {
    business: toCamel(business, BUSINESS_BY_COLUMN),
    policies: toCamel(policies, POLICY_BY_COLUMN),
    services: serviceRows.map(toView),
    faqs: faqRows.map(toView),
    entries: entryRows.map(toView),
    publish: {
      version: (st.knowledge_version as number) ?? 0,
      publishedAt: (st.knowledge_published_at as string | null) ?? null,
      lastUpdatedAt: stamps.sort().at(-1) ?? null,
      pending: { ...pending, total: pending.services + pending.faqs + pending.entries + (hasPendingBusiness ? 1 : 0) },
    },
    effective,
  };
}
