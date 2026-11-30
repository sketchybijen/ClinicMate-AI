import { requirePracticeContext } from "@/lib/api/auth";
import { handle, uuidParam } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { reviewResolveSchema } from "@/lib/validation/patients";
import { conflictError, forbiddenError, invalid, rethrow } from "../../../patients/_shared";

export const dynamic = "force-dynamic";

/**
 * POST /api/patient-reviews/[id]/resolve — a person decides an uncertain match: `link` (to one of the
 * listed candidates; blanks are filled, nothing is overwritten), `create` a new patient, or `dismiss`.
 */
export function POST(req: Request, ctx: RouteContext<"/api/patient-reviews/[id]/resolve">) {
  return handle(async () => {
    const { supabase } = await requirePracticeContext({ permission: "patients.edit" });
    const id = uuidParam((await ctx.params).id);
    const body = reviewResolveSchema.parse(await readJson(req));

    const { data, error } = await supabase.rpc("resolve_patient_match_review", {
      p_review_id: id, p_action: body.action, p_patient_id: body.patientId ?? null,
    });
    if (error) {
      return rethrow(error, {
        "23505": conflictError("This review has already been resolved"),
        "22023": invalid("That choice is not available for this review"),
        "42501": forbiddenError("You cannot resolve this review"),
      });
    }
    return ok(data);
  });
}
