import { requirePracticeContext } from "@/lib/api/auth";
import { ApiError } from "@/lib/api/errors";
import { ok, readJson, toErrorResponse } from "@/lib/api/response";
import { checkPostcodeExists } from "@/lib/address/postcode";
import { BUSINESS_MAP, POLICY_MAP, mapKeys } from "@/lib/knowledge/columns";
import { knowledgePatchSchema } from "@/lib/validation/knowledge";

export const dynamic = "force-dynamic";

/**
 * PATCH /api/knowledge/business — edit business information (name, address, contact, opening hours,
 * parking and directions) and policies. Saved as a DRAFT on the practice's settings until published.
 * Body: { business?: {...}, policies?: {...} }, each a partial update.
 */
export async function PATCH(req: Request) {
  try {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "knowledge.edit" });
    const body = knowledgePatchSchema.parse(await readJson(req));

    if (body.business?.postcode && (await checkPostcodeExists(body.business.postcode)) === "not_found") {
      throw new ApiError(422, "validation_error", "Invalid input", [{ path: "business.postcode", message: "We couldn't find that postcode. Please check it and try again." }]);
    }

    const { data: existing, error: readError } = await supabase.from("practice_settings").select("draft").eq("practice_id", practiceId).single();
    if (readError) throw readError;
    const draft = (existing.draft as { business?: Record<string, unknown>; policies?: Record<string, unknown> } | null) ?? {};

    const next = {
      business: { ...(draft.business ?? {}), ...mapKeys(body.business ?? {}, BUSINESS_MAP) },
      policies: { ...(draft.policies ?? {}), ...mapKeys(body.policies ?? {}, POLICY_MAP) },
    };
    const { error } = await supabase.from("practice_settings").update({ draft: next }).eq("practice_id", practiceId);
    if (error) throw error;
    return ok({ saved: true, pending: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
