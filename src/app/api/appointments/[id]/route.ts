import { requirePracticeContext } from "@/lib/api/auth";
import { ApiError, notFound } from "@/lib/api/errors";
import { handle, uuidParam } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { getAppointment } from "@/lib/database/appointments";
import { appointmentUpdateSchema } from "@/lib/validation/appointments";
import { rethrow } from "../../patients/_shared";
import { appointmentErrors } from "../route";

export const dynamic = "force-dynamic";

/** GET /api/appointments/[id] */
export function GET(_req: Request, ctx: RouteContext<"/api/appointments/[id]">) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "appointments.view" });
    const a = await getAppointment(supabase, practiceId, uuidParam((await ctx.params).id));
    if (!a) throw notFound("Appointment not found");
    return ok(a);
  });
}

/**
 * PATCH /api/appointments/[id] — reschedule, reassign, confirm, complete, cancel or mark no-show (appointments.manage).
 * Appointments are never deleted. The database reschedules the reminder and raises one follow-up task on cancel / no-show.
 */
export function PATCH(req: Request, ctx: RouteContext<"/api/appointments/[id]">) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "appointments.manage" });
    const id = uuidParam((await ctx.params).id);
    const b = appointmentUpdateSchema.parse(await readJson(req));
    if (b.startsAt && b.endsAt && new Date(b.endsAt) <= new Date(b.startsAt)) throw new ApiError(422, "validation_error", "The end must be after the start");
    const update = {
      ...(b.locationId !== undefined && { location_id: b.locationId }),
      ...(b.practitionerId !== undefined && { practitioner_id: b.practitionerId }),
      ...(b.appointmentType !== undefined && { appointment_type: b.appointmentType }),
      ...(b.startsAt !== undefined && { starts_at: b.startsAt }),
      ...(b.endsAt !== undefined && { ends_at: b.endsAt }),
      ...(b.status !== undefined && { status: b.status }),
      ...(b.notes !== undefined && { notes: b.notes }),
      ...(b.cancelReason !== undefined && { cancel_reason: b.cancelReason }),
    };
    if (Object.keys(update).length === 0) throw new ApiError(422, "validation_error", "Nothing to change");
    const { data, error } = await supabase.from("appointments").update(update).eq("id", id).eq("practice_id", practiceId).select("id").maybeSingle();
    if (error) return rethrow(error, appointmentErrors);
    if (!data) throw notFound("Appointment not found");
    return ok(await getAppointment(supabase, practiceId, id));
  });
}
