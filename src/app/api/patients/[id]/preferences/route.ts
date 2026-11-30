import { requirePracticeContext } from "@/lib/api/auth";
import { handle, uuidParam } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { preferencesSchema } from "@/lib/validation/patients";
import { ensurePatient, invalid, rethrow } from "../../_shared";

export const dynamic = "force-dynamic";

/** PUT /api/patients/[id]/preferences — create or update administrative contact preferences (no clinical information). */
export function PUT(req: Request, ctx: RouteContext<"/api/patients/[id]/preferences">) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "patients.edit" });
    const patientId = uuidParam((await ctx.params).id);
    const body = preferencesSchema.parse(await readJson(req));
    await ensurePatient(supabase, practiceId, patientId);

    const row = {
      practice_id: practiceId, patient_id: patientId,
      ...(body.preferredChannel !== undefined && { preferred_channel: body.preferredChannel }),
      ...(body.preferredLanguage !== undefined && { preferred_language: body.preferredLanguage }),
      ...(body.preferredLocationId !== undefined && { preferred_location_id: body.preferredLocationId }),
      ...(body.contactNotes !== undefined && { contact_notes: body.contactNotes }),
    };
    const { error } = await supabase.from("patient_preferences").upsert(row, { onConflict: "patient_id" });
    if (error) {
      return rethrow(error, {
        "23503": invalid("That location does not belong to this practice"),
        "23514": invalid("One of the values is not allowed"),
      });
    }
    return ok({ saved: true });
  });
}
