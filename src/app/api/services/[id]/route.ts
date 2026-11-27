import { knowledgeCollection } from "@/lib/api/knowledge-crud";
import { serviceCreateSchema, servicePatchSchema } from "@/lib/validation/knowledge";

export const dynamic = "force-dynamic";
const crud = knowledgeCollection("services", { create: serviceCreateSchema, patch: servicePatchSchema });

/** PATCH /api/services/[id] — edit. Changes are saved as a draft until published. */
export async function PATCH(req: Request, ctx: RouteContext<"/api/services/[id]">) {
  return crud.update(req, (await ctx.params).id);
}

/** DELETE /api/services/[id] — delete. Takes effect immediately. */
export async function DELETE(_req: Request, ctx: RouteContext<"/api/services/[id]">) {
  return crud.remove((await ctx.params).id);
}
