import { requirePracticeContext } from "@/lib/api/auth";
import { handle, uuidParam } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import type { ConsentDto } from "@/lib/patients/dto";
import { consentRecordSchema } from "@/lib/validation/patients";
import { ensurePatient, forbiddenError, invalid, rethrow } from "../../_shared";

export const dynamic = "force-dynamic";

/** GET /api/patients/[id]/consent — the effective position per purpose and channel. */
export function GET(_req: Request, ctx: RouteContext<"/api/patients/[id]/consent">) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "patients.view" });
    const patientId = uuidParam((await ctx.params).id);
    await ensurePatient(supabase, practiceId, patientId);
    const { data, error } = await supabase.rpc("patient_consent_overview", { p_patient_id: patientId });
    if (error) throw error;
    const rows = (data ?? []) as { purpose: string; channel: string; status: ConsentDto["status"]; source: string; recorded_at: string }[];
    return ok(rows.map((r): ConsentDto => ({ purpose: r.purpose, channel: r.channel, status: r.status, source: r.source, recordedAt: r.recorded_at })));
  });
}

/**
 * POST /api/patients/[id]/consent — append an entry to the consent ledger (never edits history).
 * A grant must say how the patient agreed and carry written evidence; imported data can never grant.
 */
export function POST(req: Request, ctx: RouteContext<"/api/patients/[id]/consent">) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "patients.edit" });
    const patientId = uuidParam((await ctx.params).id);
    const body = consentRecordSchema.parse(await readJson(req));
    await ensurePatient(supabase, practiceId, patientId);

    const { data, error } = await supabase.rpc("record_consent", {
      p_patient_id: patientId, p_purpose: body.purpose, p_channel: body.channel, p_status: body.status,
      p_source: body.source, p_evidence: body.evidence ?? null,
    });
    if (error) {
      return rethrow(error, {
        "23514": invalid("A grant needs a patient-evidence source and written evidence of when and how they agreed"),
        "42501": forbiddenError("You cannot record consent for this patient"),
        "22023": invalid("That consent source cannot be recorded by staff"),
      });
    }
    return ok({ consentId: data as string }, 201);
  });
}
