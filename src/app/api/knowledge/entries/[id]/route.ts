import { knowledgeCollection } from "@/lib/api/knowledge-crud";
import { entryCreateSchema, entryPatchSchema } from "@/lib/validation/knowledge";

export const dynamic = "force-dynamic";
const crud = knowledgeCollection("knowledge_entries", { create: entryCreateSchema, patch: entryPatchSchema });

/** PATCH /api/knowledge/entries/[id] — edit. Changes are saved as a draft until published. */
export async function PATCH(req: Request, ctx: RouteContext<"/api/knowledge/entries/[id]">) {
  return crud.update(req, (await ctx.params).id);
}

/** DELETE /api/knowledge/entries/[id] — delete. Takes effect immediately. */
export async function DELETE(_req: Request, ctx: RouteContext<"/api/knowledge/entries/[id]">) {
  return crud.remove((await ctx.params).id);
}
