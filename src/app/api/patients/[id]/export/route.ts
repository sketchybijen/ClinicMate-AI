import { NextResponse } from "next/server";
import { requirePracticeContext } from "@/lib/api/auth";
import { handle, uuidParam } from "@/lib/api/route";
import { ensurePatient, forbiddenError, rethrow } from "../../_shared";

export const dynamic = "force-dynamic";

/**
 * GET /api/patients/[id]/export — everything held about the patient (subject access), as a JSON
 * download. Needs patients.export (managers and owners). The export is logged in the audit log.
 */
export function GET(_req: Request, ctx: RouteContext<"/api/patients/[id]/export">) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "patients.export" });
    const patientId = uuidParam((await ctx.params).id);
    await ensurePatient(supabase, practiceId, patientId);

    const { data, error } = await supabase.rpc("export_patient_data", { p_patient_id: patientId });
    if (error) return rethrow(error, { "42501": forbiddenError("You cannot export this patient's data") });
    return NextResponse.json({ data }, {
      headers: {
        "Content-Disposition": `attachment; filename="patient-${patientId}.json"`,
        "Cache-Control": "no-store",
      },
    });
  });
}
