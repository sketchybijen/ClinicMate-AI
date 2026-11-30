import { requirePracticeContext } from "@/lib/api/auth";
import { handle, parseQuery } from "@/lib/api/route";
import { ok } from "@/lib/api/response";
import { listConversations } from "@/lib/database/inbox";
import { inboxQuery } from "@/lib/validation/inbox";

export const dynamic = "force-dynamic";

/** GET /api/inbox — conversations for the practice (both channels), newest first. Needs conversations.view. */
export async function GET(req: Request) {
  return handle(async () => {
    const { supabase, practiceId, user } = await requirePracticeContext({ permission: "conversations.view" });
    const q = parseQuery(inboxQuery, req.url);
    return ok(await listConversations(supabase, practiceId, user.id, q));
  });
}
