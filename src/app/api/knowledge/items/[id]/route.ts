import { requirePracticeContext } from "@/lib/api/auth";
import { forbidden } from "@/lib/api/errors";
import { handle, uuidParam } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { can } from "@/lib/auth/permissions";
import { getItemDto } from "@/lib/database/knowledge";
import { ITEM_DRAFT_MAP, mapKeys } from "@/lib/knowledge/columns";
import { itemPatchSchema } from "@/lib/validation/knowledge";
import { conflictError, invalid } from "@/app/api/patients/_shared";
import { datesInOrder, deleteDraft, knowledgeCtx, loadForWrite, rethrowKnowledge, type Row } from "../../_shared";

export const dynamic = "force-dynamic";

/**
 * PATCH /api/knowledge/items/[id] — edit. Wording, dates, keywords, data and order are saved to the
 * DRAFT; live values never change until publish. `aiVisible` is the exception: it is a safety switch
 * and takes effect immediately.
 */
export function PATCH(req: Request, ctx: RouteContext<"/api/knowledge/items/[id]">) {
  return handle(async () => {
    const c = await requirePracticeContext();
    if (!can(c, "knowledge.edit") && !can(c, "organisation.manage")) throw forbidden("Your role cannot edit knowledge.");
    const id = uuidParam((await ctx.params).id);
    const input = itemPatchSchema.parse(await readJson(req));
    const row = await loadForWrite(c.supabase, c, "item", id, "id, practice_id, status, draft, effective_from, expires_on");
    if (row.status === "archived") throw conflictError("Restore this item before editing it.");

    const { aiVisible, ...content } = input;
    const changes = mapKeys(content, ITEM_DRAFT_MAP);
    const draft: Row = { ...((row.draft as Row | null) ?? {}), ...changes };
    const from = "effective_from" in draft ? draft.effective_from : row.effective_from;
    const to = "expires_on" in draft ? draft.expires_on : row.expires_on;
    if (!datesInOrder(from, to)) throw invalid("The expiry date must be on or after the effective date.");

    const update: Row = {};
    if (Object.keys(changes).length > 0) update.draft = draft;
    if (aiVisible !== undefined) update.ai_visible = aiVisible;
    const { error } = await c.supabase.from("knowledge_items").update(update).eq("id", id);
    if (error) rethrowKnowledge(error);
    return ok(await getItemDto(c.supabase, knowledgeCtx(c), id));
  });
}

/** DELETE /api/knowledge/items/[id] — only never-published drafts. Published content is archived instead. */
export function DELETE(_req: Request, ctx: RouteContext<"/api/knowledge/items/[id]">) {
  return handle(async () => {
    const c = await requirePracticeContext();
    if (!can(c, "knowledge.edit") && !can(c, "organisation.manage")) throw forbidden("Your role cannot delete knowledge.");
    await deleteDraft(c.supabase, c, "item", uuidParam((await ctx.params).id));
    return ok({ deleted: true });
  });
}
