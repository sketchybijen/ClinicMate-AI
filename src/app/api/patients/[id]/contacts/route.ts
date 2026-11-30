import { requirePracticeContext } from "@/lib/api/auth";
import { handle, uuidParam } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import type { ContactDto } from "@/lib/patients/dto";
import { contactCreateSchema } from "@/lib/validation/patients";
import { conflictError, ensurePatient, invalid, rethrow } from "../../_shared";

export const dynamic = "force-dynamic";

/** POST /api/patients/[id]/contacts — add a phone, mobile or email. Normalised by the database. */
export function POST(req: Request, ctx: RouteContext<"/api/patients/[id]/contacts">) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "patients.edit" });
    const patientId = uuidParam((await ctx.params).id);
    const body = contactCreateSchema.parse(await readJson(req));
    await ensurePatient(supabase, practiceId, patientId);

    const { data, error } = await supabase.from("patient_contacts")
      .insert({ practice_id: practiceId, patient_id: patientId, kind: body.kind, value: body.value, is_primary: body.isPrimary, label: body.label ?? null })
      .select("id, kind, value, is_primary, label, source").single();
    if (error) {
      return rethrow(error, {
        "23505": conflictError("That contact already exists for this patient, or this patient already has a primary contact of that kind"),
        "23514": invalid("That phone number or email address is not valid"),
      });
    }
    const c = data as { id: string; kind: ContactDto["kind"]; value: string; is_primary: boolean; label: string | null; source: string };
    return ok({ id: c.id, kind: c.kind, value: c.value, isPrimary: c.is_primary, label: c.label, source: c.source } satisfies ContactDto, 201);
  });
}
