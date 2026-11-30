import { requirePracticeContext } from "@/lib/api/auth";
import { notFound } from "@/lib/api/errors";
import { handle, uuidParam } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { getPatientDetail, logPatientView } from "@/lib/database/patients";
import { patientUpdateSchema } from "@/lib/validation/patients";
import { invalid, rethrow } from "../_shared";

export const dynamic = "force-dynamic";

/**
 * GET /api/patients/[id] — the full profile. Opening a record is audited, and the audit entry is
 * mandatory: if it cannot be written the read fails (nothing is returned without a trace).
 */
export function GET(_req: Request, ctx: RouteContext<"/api/patients/[id]">) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "patients.view" });
    const id = uuidParam((await ctx.params).id);
    const detail = await getPatientDetail(supabase, practiceId, id);
    if (!detail) throw notFound("Patient not found");
    await logPatientView(supabase, practiceId, id);
    return ok(detail);
  });
}

/** PATCH /api/patients/[id] — edit demographics and status. Contact, consent and WhatsApp binding have their own endpoints. */
export function PATCH(req: Request, ctx: RouteContext<"/api/patients/[id]">) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "patients.edit" });
    const id = uuidParam((await ctx.params).id);
    const body = patientUpdateSchema.parse(await readJson(req));

    const update = {
      ...(body.firstName !== undefined && { first_name: body.firstName }),
      ...(body.lastName !== undefined && { last_name: body.lastName }),
      ...(body.preferredName !== undefined && { preferred_name: body.preferredName }),
      ...(body.dateOfBirth !== undefined && { date_of_birth: body.dateOfBirth }),
      ...(body.status !== undefined && { status: body.status }),
    };
    const { data, error } = await supabase.from("patients").update(update).eq("id", id).eq("practice_id", practiceId).select("id").maybeSingle();
    if (error) return rethrow(error, { "23514": invalid("One of the values is not allowed") });
    if (!data) throw notFound("Patient not found");

    const detail = await getPatientDetail(supabase, practiceId, id);
    if (!detail) throw notFound("Patient not found");
    return ok(detail);
  });
}
