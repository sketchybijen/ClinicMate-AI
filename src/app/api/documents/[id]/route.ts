import { requirePracticeContext } from "@/lib/api/auth";
import { ApiError, notFound } from "@/lib/api/errors";
import { handle, uuidParam } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { getDocument } from "@/lib/database/documents";
import { documentDeleteSchema, documentUpdateSchema } from "@/lib/validation/documents";

export const dynamic = "force-dynamic";

/** GET /api/documents/[id] — one document's details (documents.view; clinical needs documents.clinical). */
export function GET(_req: Request, ctx: RouteContext<"/api/documents/[id]">) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "documents.view" });
    const doc = await getDocument(supabase, practiceId, uuidParam((await ctx.params).id));
    if (!doc) throw notFound("Document not found");
    return ok(doc);
  });
}

/** PATCH /api/documents/[id] — rename or recategorise (documents.upload). The file itself never changes. */
export function PATCH(req: Request, ctx: RouteContext<"/api/documents/[id]">) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "documents.upload" });
    const id = uuidParam((await ctx.params).id);
    const b = documentUpdateSchema.parse(await readJson(req));
    const update = { ...(b.title !== undefined && { title: b.title }), ...(b.category !== undefined && { category: b.category }) };
    if (Object.keys(update).length === 0) throw new ApiError(422, "validation_error", "Nothing to change");

    const { data, error } = await supabase.from("documents").update(update)
      .eq("practice_id", practiceId).eq("id", id).select("id").maybeSingle();
    if (error) {
      if (error.code === "42501") throw new ApiError(403, "forbidden", "You cannot make a document clinical");
      throw error;
    }
    if (!data) throw notFound("Document not found");
    return ok(await getDocument(supabase, practiceId, id));
  });
}

/**
 * DELETE /api/documents/[id] — remove the file and keep a tombstone (who deleted it, when and why).
 * You may delete your own uploads; managers and owners may delete anyone's. The file itself is queued
 * for removal from storage by the daily purge.
 */
export function DELETE(req: Request, ctx: RouteContext<"/api/documents/[id]">) {
  return handle(async () => {
    const { supabase } = await requirePracticeContext({ permission: "documents.upload" });
    const id = uuidParam((await ctx.params).id);
    const raw = await readJson(req).catch(() => ({}));
    const { reason } = documentDeleteSchema.parse(raw ?? {});

    const { error } = await supabase.rpc("delete_document", { p_document_id: id, p_reason: reason });
    if (error) {
      if (error.code === "P0002") throw notFound("Document not found");
      if (error.code === "42501") throw new ApiError(403, "forbidden", "You cannot delete this document");
      throw error;
    }
    return ok({ deleted: true, documentId: id });
  });
}
