import { requirePracticeContext } from "@/lib/api/auth";
import { ApiError } from "@/lib/api/errors";
import { handle } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { listTemplates } from "@/lib/database/inbox";
import { templateCreateSchema } from "@/lib/validation/inbox";

export const dynamic = "force-dynamic";

/** GET /api/templates?channel=&activeOnly=true — needs conversations.view (everyone who can reply can use them). */
export async function GET(req: Request) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "conversations.view" });
    const p = new URL(req.url).searchParams;
    const channel = p.get("channel");
    return ok(await listTemplates(supabase, practiceId, { channel: channel === "whatsapp" || channel === "email" ? channel : undefined, activeOnly: p.get("activeOnly") === "true" }));
  });
}

/** POST /api/templates — needs templates.manage. Practice comes from the session, never the body. */
export async function POST(req: Request) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "templates.manage" });
    const t = templateCreateSchema.parse(await readJson(req));
    const { data, error } = await supabase.from("message_templates").insert({
      practice_id: practiceId, name: t.name, channel: t.channel, category: t.category, subject: t.subject ?? null, body: t.body,
      whatsapp_template_name: t.whatsappTemplateName ?? null, is_active: t.isActive,
    }).select("id").single();
    if (error) {
      if (error.code === "23505") throw new ApiError(409, "conflict", "A template with that name already exists");
      if (error.code === "23514") throw new ApiError(422, "validation_error", "One of the values is not allowed");
      throw error;
    }
    return ok({ id: data.id }, 201);
  });
}
