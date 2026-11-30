import { requirePracticeContext } from "@/lib/api/auth";
import { handle, uuidParam } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { eraseSchema } from "@/lib/validation/patients";
import { ensurePatient, forbiddenError, invalid, rethrow } from "../../_shared";

export const dynamic = "force-dynamic";

/**
 * POST /api/patients/[id]/erase — permanently erase the patient and everything linked to them
 * (UK GDPR erasure). Needs patients.delete (managers and owners) and an explicit `confirm: true`.
 * The audit log keeps an entry with ids and the reason only.
 */
export function POST(req: Request, ctx: RouteContext<"/api/patients/[id]/erase">) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "patients.delete" });
    const patientId = uuidParam((await ctx.params).id);
    const body = eraseSchema.parse(await readJson(req));
    await ensurePatient(supabase, practiceId, patientId);

    const { error } = await supabase.rpc("erase_patient", { p_patient_id: patientId, p_reason: body.reason });
    if (error) {
      return rethrow(error, {
        "42501": forbiddenError("You cannot erase this patient"),
        "22023": invalid("Choose a valid reason"),
      });
    }
    return ok({ erased: true });
  });
}
