import { requirePracticeContext } from "@/lib/api/auth";
import { notFound } from "@/lib/api/errors";
import { handle, uuidParam } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { contactUpdateSchema } from "@/lib/validation/patients";
import { conflictError, invalid, rethrow } from "../../../_shared";

export const dynamic = "force-dynamic";

/** PATCH /api/patients/[id]/contacts/[contactId] — change the value, label or primary flag. */
export function PATCH(req: Request, ctx: RouteContext<"/api/patients/[id]/contacts/[contactId]">) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "patients.edit" });
    const params = await ctx.params;
    const patientId = uuidParam(params.id);
    const contactId = uuidParam(params.contactId);
    const body = contactUpdateSchema.parse(await readJson(req));

    const update = {
      ...(body.value !== undefined && { value: body.value }),
      ...(body.isPrimary !== undefined && { is_primary: body.isPrimary }),
      ...(body.label !== undefined && { label: body.label }),
    };
    const { data, error } = await supabase.from("patient_contacts").update(update)
      .eq("id", contactId).eq("patient_id", patientId).eq("practice_id", practiceId).select("id").maybeSingle();
    if (error) {
      return rethrow(error, {
        "23505": conflictError("That contact already exists for this patient, or this patient already has a primary contact of that kind"),
        "23514": invalid("That phone number or email address is not valid"),
      });
    }
    if (!data) throw notFound("Contact not found");
    return ok({ id: contactId, updated: true });
  });
}

/** DELETE /api/patients/[id]/contacts/[contactId] */
export function DELETE(_req: Request, ctx: RouteContext<"/api/patients/[id]/contacts/[contactId]">) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "patients.edit" });
    const params = await ctx.params;
    const patientId = uuidParam(params.id);
    const contactId = uuidParam(params.contactId);
    const { data, error } = await supabase.from("patient_contacts").delete()
      .eq("id", contactId).eq("patient_id", patientId).eq("practice_id", practiceId).select("id");
    if (error) throw error;
    if (!data?.length) throw notFound("Contact not found");
    return ok({ deleted: true });
  });
}
