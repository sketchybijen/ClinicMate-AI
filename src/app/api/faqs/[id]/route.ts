import { knowledgeCollection } from "@/lib/api/knowledge-crud";
import { faqCreateSchema, faqPatchSchema } from "@/lib/validation/knowledge";

export const dynamic = "force-dynamic";
const crud = knowledgeCollection("faqs", { create: faqCreateSchema, patch: faqPatchSchema });

/** PATCH /api/faqs/[id] — edit. Changes are saved as a draft until published. */
export async function PATCH(req: Request, ctx: RouteContext<"/api/faqs/[id]">) {
  return crud.update(req, (await ctx.params).id);
}

/** DELETE /api/faqs/[id] — delete. Takes effect immediately. */
export async function DELETE(_req: Request, ctx: RouteContext<"/api/faqs/[id]">) {
  return crud.remove((await ctx.params).id);
}
