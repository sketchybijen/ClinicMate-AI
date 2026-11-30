import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { buildKnowledge, itemFromDb, MAX_FAQS, resolvePreview, serviceFromDb, type CategoryMap } from "@/lib/ai/knowledge-build";
import type { ReceptionistStore } from "@/lib/ai/receptionist";
import { rank } from "@/lib/ai/retrieval";
import type { ChatMessage, CollectedFields, Knowledge } from "@/lib/ai/types";

/**
 * Loads what the receptionist may know. Runs with the SERVICE ROLE, so every query is filtered by
 * the practice id that came from the verified inbound message (or the signed-in staff member), never from
 * anything the patient wrote.
 *
 * Patients are only ever answered from PUBLISHED content, and the database decides what that is:
 * ai_knowledge_items() / ai_services() return only items that are published, visible to the assistant,
 * inside their dates, clinically reviewed (for quote-only wording), in scope for the location and not
 * overridden by a narrower item. The assistant answers for the practice's PRIMARY location until
 * conversations carry a location.
 *
 * `preview` ("Test your AI" for signed-in staff) overlays unpublished drafts and applies the same rules
 * in TypeScript (src/lib/knowledge/resolve.ts), and reports what it is NOT using and why.
 */
const must = <T extends { error: { message: string } | null }>(r: T): T => {
  if (r.error) throw new Error(r.error.message);
  return r;
};

const HISTORY_LIMIT = 16;
type Row = Record<string, unknown>;

const LOCATION_FIELDS = "id, address_line1, address_line2, city, postcode, phone, email, website, opening_hours, draft";

async function loadCategories(db: SupabaseClient): Promise<CategoryMap> {
  const { data } = must(await db.from("knowledge_categories").select("key, label, ai_handling"));
  return Object.fromEntries(((data ?? []) as Row[]).map((c) => [c.key as string, { label: c.label as string, aiHandling: c.ai_handling as "answer" | "quote_only" }]));
}

const todayIso = () => new Date().toISOString().slice(0, 10);

export function createReceptionistStore(db: SupabaseClient): ReceptionistStore {
  return {
    async loadKnowledge(practiceId, terms, options): Promise<Knowledge> {
      const preview = options?.preview === true;
      const [practice, location, settings, categories] = await Promise.all([
        db.from("practices").select("name, timezone, currency, organisation_id").eq("id", practiceId).single(),
        db.from("locations").select(LOCATION_FIELDS).eq("practice_id", practiceId).eq("is_primary", true).single(),
        preview ? db.from("practice_settings").select("draft").eq("practice_id", practiceId).single() : Promise.resolve({ data: null, error: null }),
        loadCategories(db),
      ]);
      for (const r of [practice, location, settings]) must(r as { error: { message: string } | null });
      const p = practice.data as Row; const loc = location.data as Row;
      const locationId = loc.id as string;

      let itemRows: Row[]; let serviceRows: Row[];
      let rankedItemIds: string[]; let notUsed: Knowledge["notUsed"];
      let items; let services;

      if (!preview) {
        const [i, s, hits] = await Promise.all([
          db.rpc("ai_knowledge_items", { p_practice_id: practiceId, p_location_id: locationId }),
          db.rpc("ai_services", { p_practice_id: practiceId, p_location_id: locationId }),
          db.rpc("search_knowledge", { p_practice_id: practiceId, p_location_id: locationId, p_terms: terms, p_limit: MAX_FAQS }),
        ]);
        itemRows = (must(i).data ?? []) as Row[]; serviceRows = (must(s).data ?? []) as Row[];
        rankedItemIds = ((must(hits).data ?? []) as { kind: string; id: string }[]).filter((h) => h.kind === "item").map((h) => h.id);
        items = itemRows.map((r) => itemFromDb(r, categories));
        services = serviceRows.map((r) => serviceFromDb(r));
      } else {
        // Raw rows (organisation-shared items included) with drafts overlaid, then the same rules in TypeScript.
        const [i, s] = await Promise.all([
          db.from("knowledge_items").select("*").eq("organisation_id", p.organisation_id as string).neq("status", "archived")
            .or(`practice_id.is.null,practice_id.eq.${practiceId}`),
          db.from("services").select("*").eq("practice_id", practiceId).neq("status", "archived"),
        ]);
        const all = (must(i).data ?? []) as Row[];
        const resolved = resolvePreview(
          all.map((r) => itemFromDb(r, categories, { applyDraft: true })),
          ((must(s).data ?? []) as Row[]).map((r) => serviceFromDb(r, { applyDraft: true })),
          { today: todayIso(), locationId },
        );
        items = resolved.items; services = resolved.services; notUsed = resolved.notUsed;
        const q = terms.join(" ");
        rankedItemIds = rank(items.map((it) => ({ id: it.id, name: it.title, keywords: it.keywords, extra: it.body })), q).map((r) => r.item.id);
      }

      // Pending edits to the location and the practice name (preview only).
      const locDraft = preview ? (loc.draft as Row | null) : null;
      const lv = (k: string) => (locDraft && k in locDraft ? locDraft[k] : loc[k]);
      const nameDraft = preview ? ((settings.data as Row | null)?.draft as Row | null) : null;

      return buildKnowledge({
        practice: { name: (nameDraft?.name as string | undefined) ?? (p.name as string), timezone: p.timezone as string, currency: p.currency as string },
        location: {
          addressLine1: (lv("address_line1") as string | null) ?? null, addressLine2: (lv("address_line2") as string | null) ?? null,
          city: (lv("city") as string | null) ?? null, postcode: (lv("postcode") as string | null) ?? null,
          phone: (lv("phone") as string | null) ?? null, email: (lv("email") as string | null) ?? null, website: (lv("website") as string | null) ?? null,
          openingHours: lv("opening_hours") ?? {},
        },
        items, services, rankedItemIds, notUsed,
      });
    },

    async loadConversation(practiceId, conversationId) {
      const [conv, msgs] = await Promise.all([
        db.from("conversations").select("collected_fields").eq("id", conversationId).eq("practice_id", practiceId).single(),
        db.from("messages").select("direction, body, created_at").eq("conversation_id", conversationId).eq("practice_id", practiceId)
          .neq("status", "failed").order("created_at", { ascending: false }).limit(HISTORY_LIMIT),
      ]);
      must(conv); must(msgs);
      const history: ChatMessage[] = (msgs.data ?? []).reverse()
        .filter((m) => m.body && m.body.trim())
        .map((m) => ({ role: m.direction === "inbound" ? "user" : "assistant", content: m.body }));
      return { collected: (conv.data?.collected_fields ?? {}) as CollectedFields, history };
    },
  };
}
