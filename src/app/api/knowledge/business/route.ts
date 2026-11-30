import { requirePracticeContext } from "@/lib/api/auth";
import { handle } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { businessNameSchema } from "@/lib/validation/knowledge";
import { rethrowKnowledge } from "../_shared";

export const dynamic = "force-dynamic";

/**
 * PATCH /api/knowledge/business { name } — change the practice name. Saved as a DRAFT on the
 * practice's settings and applied when published. (Address, phone and opening hours belong to each
 * location: PATCH /api/locations/[id].)
 */
export function PATCH(req: Request) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "knowledge.edit" });
    const { name } = businessNameSchema.parse(await readJson(req));
    const { data: existing, error: readError } = await supabase.from("practice_settings").select("draft").eq("practice_id", practiceId).single();
    if (readError) throw readError;
    const draft = { ...((existing as { draft: Record<string, unknown> | null }).draft ?? {}), name };
    const { error } = await supabase.from("practice_settings").update({ draft }).eq("practice_id", practiceId);
    if (error) rethrowKnowledge(error);
    return ok({ saved: true, pending: true });
  });
}
