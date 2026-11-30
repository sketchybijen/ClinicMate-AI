import { requirePracticeContext } from "@/lib/api/auth";
import { handle, uuidParam } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { leadCreateSchema } from "@/lib/validation/patients";
import { ensurePatient, invalid, rethrow } from "../../_shared";

export const dynamic = "force-dynamic";

/** POST /api/patients/[id]/leads — open an enquiry for this patient. */
export function POST(req: Request, ctx: RouteContext<"/api/patients/[id]/leads">) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "patients.edit" });
    const patientId = uuidParam((await ctx.params).id);
    const body = leadCreateSchema.parse(await readJson(req));
    await ensurePatient(supabase, practiceId, patientId);

    const { data, error } = await supabase.from("leads")
      .insert({
        practice_id: practiceId, patient_id: patientId, interest: body.interest ?? null, source: body.source,
        location_id: body.locationId ?? null, assigned_to: body.assignedTo ?? null,
      })
      .select("id").single();
    if (error) {
      return rethrow(error, {
        "23514": invalid("That person cannot be assigned: they have no access to this practice"),
        "23503": invalid("That location does not belong to this practice"),
      });
    }
    return ok({ leadId: (data as { id: string }).id }, 201);
  });
}
