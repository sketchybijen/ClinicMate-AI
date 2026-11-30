import { requirePracticeContext } from "@/lib/api/auth";
import { ApiError, notFound } from "@/lib/api/errors";
import { handle, uuidParam } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { templateUpdateSchema } from "@/lib/validation/inbox";

export const dynamic = "force-dynamic";

/** PATCH /api/templates/[id] — needs templates.manage. WhatsApp approval status is not editable here. */
export async function PATCH(req: Request, ctx: RouteContext<"/api/templates/[id]">) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "templates.manage" });
    const id = uuidParam((await ctx.params).id);
    const t = templateUpdateSchema.parse(await readJson(req));
    const update = Object.fromEntries(Object.entries({
      name: t.name, channel: t.channel, category: t.category, subject: t.subject, body: t.body,
      whatsapp_template_name: t.whatsappTemplateName, is_active: t.isActive,
    }).filter(([, v]) => v !== undefined));
    const { data, error } = await supabase.from("message_templates").update(update).eq("practice_id", practiceId).eq("id", id).select("id");
    if (error) {
      if (error.code === "23505") throw new ApiError(409, "conflict", "A template with that name already exists");
      if (error.code === "23514") throw new ApiError(422, "validation_error", "One of the values is not allowed");
      throw error;
    }
    if (!data?.length) throw notFound("Template not found");
    return ok({ updated: true });
  });
}

/** DELETE /api/templates/[id] — needs templates.manage. */
export async function DELETE(_req: Request, ctx: RouteContext<"/api/templates/[id]">) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "templates.manage" });
    const id = uuidParam((await ctx.params).id);
    const { data, error } = await supabase.from("message_templates").delete().eq("practice_id", practiceId).eq("id", id).select("id");
    if (error) throw error;
    if (!data?.length) throw notFound("Template not found");
    return ok({ deleted: true });
  });
}
