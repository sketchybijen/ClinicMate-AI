import { requirePracticeContext } from "@/lib/api/auth";
import { notFound } from "@/lib/api/errors";
import { handle, uuidParam } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { noteSchema } from "@/lib/validation/inbox";

export const dynamic = "force-dynamic";

/** POST /api/conversations/[id]/notes {body} — an internal note (never sent to the patient). Needs conversations.reply. */
export async function POST(req: Request, ctx: RouteContext<"/api/conversations/[id]/notes">) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "conversations.reply" });
    const id = uuidParam((await ctx.params).id);
    const { body } = noteSchema.parse(await readJson(req));
    const { data: conv, error: convError } = await supabase.from("conversations").select("id").eq("practice_id", practiceId).eq("id", id).maybeSingle();
    if (convError) throw convError;
    if (!conv) throw notFound("Conversation not found");
    const { data, error } = await supabase.from("conversation_notes").insert({ practice_id: practiceId, conversation_id: id, body }).select("id, body, created_at").single();
    if (error) throw error;
    return ok({ id: data.id, body: data.body, createdAt: data.created_at }, 201);
  });
}
