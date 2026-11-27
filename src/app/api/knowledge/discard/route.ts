import { requireSalonContext } from "@/lib/api/auth";
import { ok, toErrorResponse } from "@/lib/api/response";

export const dynamic = "force-dynamic";

/** POST /api/knowledge/discard — throw away every unpublished change. Published content is untouched. */
export async function POST() {
  try {
    const { supabase, salonId } = await requireSalonContext({ roles: ["owner", "admin"] });
    const { data, error } = await supabase.rpc("discard_knowledge_drafts", { p_salon_id: salonId });
    if (error) throw error;
    return ok({ discarded: true, ...(data as object) });
  } catch (err) {
    return toErrorResponse(err);
  }
}
