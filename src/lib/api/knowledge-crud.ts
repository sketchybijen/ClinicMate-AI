import "server-only";
import type { ZodType } from "zod";
import { requirePracticeContext } from "@/lib/api/auth";
import { notFound } from "@/lib/api/errors";
import { ok, readJson, toErrorResponse } from "@/lib/api/response";
import { toColumns, withDraft, isPending, type Kind } from "@/lib/knowledge/columns";
import { uuidSchema } from "@/lib/validation/whatsapp";

/**
 * Shared CRUD for the three kinds of knowledge rows (services, FAQs, custom information).
 *
 * All writes run under the signed-in user's session, so Row Level Security limits them to their own
 * practice and to owners/admins. Users cannot update live columns at all (column grants); they can
 *   - INSERT a new row (a trigger forces it to start as an unpublished draft), and
 *   - write the `draft` column of an existing row.
 * Nothing reaches patients until publish_knowledge() promotes it.
 */
const SELECT: Record<Kind, string> = {
  services: "id, name, category, description, price_cents, price_is_from, duration_minutes, additional_info, keywords, is_active, sort_order, status, draft, published_at, created_at, updated_at",
  faqs: "id, question, answer, keywords, is_active, sort_order, status, draft, published_at, created_at, updated_at",
  knowledge_entries: "id, kind, title, body, keywords, expires_on, is_active, sort_order, status, draft, published_at, created_at, updated_at",
};

type Row = { id: string; status: string; draft: Record<string, unknown> | null } & Record<string, unknown>;

/** What the dashboard shows: live values with pending edits applied, plus flags for the badges. */
export function toView(row: Row) {
  const { draft, ...effective } = withDraft(row) as Row;
  void draft;
  return { ...effective, status: row.status, hasPendingChanges: isPending(row), isNew: row.status === "draft" };
}

export function knowledgeCollection(kind: Kind, schemas: { create: ZodType<Record<string, unknown>>; patch: ZodType<Record<string, unknown>> }) {
  const writers = { permission: "knowledge.edit" } as const;

  return {
    async list() {
      try {
        const { supabase, practiceId } = await requirePracticeContext({ permission: "knowledge.view" });
        const { data, error } = await supabase.from(kind).select(SELECT[kind]).eq("practice_id", practiceId).order("sort_order").order("created_at");
        if (error) throw error;
        return ok(((data ?? []) as unknown as Row[]).map(toView));
      } catch (err) { return toErrorResponse(err); }
    },

    async create(req: Request) {
      try {
        const { supabase, practiceId } = await requirePracticeContext(writers);
        const input = schemas.create.parse(await readJson(req));
        const { data, error } = await supabase.from(kind).insert({ practice_id: practiceId, ...toColumns(kind, input) }).select(SELECT[kind]).single();
        if (error) throw error;
        return ok(toView(data as unknown as Row), 201);
      } catch (err) { return toErrorResponse(err); }
    },

    async update(req: Request, rawId: string) {
      try {
        const { supabase, practiceId } = await requirePracticeContext(writers);
        const id = uuidSchema.safeParse(rawId);
        if (!id.success) throw notFound("Not found");
        const changes = toColumns(kind, schemas.patch.parse(await readJson(req)));

        const { data: existing, error: readError } = await supabase.from(kind).select("id, draft").eq("id", id.data).eq("practice_id", practiceId).maybeSingle();
        if (readError) throw readError;
        if (!existing) throw notFound("Not found");

        // Edits accumulate in the draft; the live (published) columns are untouched until publish.
        const draft = { ...((existing.draft as Record<string, unknown> | null) ?? {}), ...changes };
        const { data, error } = await supabase.from(kind).update({ draft }).eq("id", id.data).eq("practice_id", practiceId).select(SELECT[kind]).single();
        if (error) throw error;
        return ok(toView(data as unknown as Row));
      } catch (err) { return toErrorResponse(err); }
    },

    async remove(rawId: string) {
      try {
        const { supabase, practiceId } = await requirePracticeContext(writers);
        const id = uuidSchema.safeParse(rawId);
        if (!id.success) throw notFound("Not found");
        // Deleting takes effect immediately: removing wrong information from patients should never wait for a publish.
        const { data, error } = await supabase.from(kind).delete().eq("id", id.data).eq("practice_id", practiceId).select("id");
        if (error) throw error;
        if (!data?.length) throw notFound("Not found");
        return ok({ deleted: true });
      } catch (err) { return toErrorResponse(err); }
    },
  };
}
