import { requirePracticeContext } from "@/lib/api/auth";
import { handle, uuidParam } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { getServiceDto } from "@/lib/database/knowledge";
import { SERVICE_DRAFT_MAP, mapKeys } from "@/lib/knowledge/columns";
import { servicePatchSchema } from "@/lib/validation/knowledge";
import { conflictError, invalid } from "@/app/api/patients/_shared";
import { datesInOrder, deleteDraft, knowledgeCtx, loadForWrite, rethrowKnowledge, type Row } from "../../knowledge/_shared";

export const dynamic = "force-dynamic";

/** PATCH /api/services/[id] — edit. Everything is saved to the DRAFT except `aiVisible` (a safety switch, immediate). */
export function PATCH(req: Request, ctx: RouteContext<"/api/services/[id]">) {
  return handle(async () => {
    const c = await requirePracticeContext({ permission: "knowledge.edit" });
    const id = uuidParam((await ctx.params).id);
    const input = servicePatchSchema.parse(await readJson(req));
    const row = await loadForWrite(c.supabase, c, "service", id, "id, practice_id, status, draft, effective_from, expires_on");
    if (row.status === "archived") throw conflictError("Restore this service before editing it.");

    const { aiVisible, ...content } = input;
    const changes = mapKeys(content, SERVICE_DRAFT_MAP);
    const draft: Row = { ...((row.draft as Row | null) ?? {}), ...changes };
    const from = "effective_from" in draft ? draft.effective_from : row.effective_from;
    const to = "expires_on" in draft ? draft.expires_on : row.expires_on;
    if (!datesInOrder(from, to)) throw invalid("The expiry date must be on or after the effective date.");

    const update: Row = {};
    if (Object.keys(changes).length > 0) update.draft = draft;
    if (aiVisible !== undefined) update.ai_visible = aiVisible;
    const { error } = await c.supabase.from("services").update(update).eq("id", id);
    if (error) rethrowKnowledge(error);
    return ok(await getServiceDto(c.supabase, knowledgeCtx(c), id));
  });
}

/** DELETE /api/services/[id] — only never-published drafts. Published services are archived instead. */
export function DELETE(_req: Request, ctx: RouteContext<"/api/services/[id]">) {
  return handle(async () => {
    const c = await requirePracticeContext({ permission: "knowledge.edit" });
    await deleteDraft(c.supabase, c, "service", uuidParam((await ctx.params).id));
    return ok({ deleted: true });
  });
}
