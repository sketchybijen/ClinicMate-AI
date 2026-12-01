import { requirePracticeContext } from "@/lib/api/auth";
import { ApiError } from "@/lib/api/errors";
import { handle, parseQuery } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { getAppointment, listAppointments } from "@/lib/database/appointments";
import { appointmentCreateSchema, appointmentListQuery } from "@/lib/validation/appointments";
import { rethrow } from "../patients/_shared";

export const dynamic = "force-dynamic";

/** The same mapping for create and update: double-booking is a conflict, bad links are validation errors. */
export const appointmentErrors = {
  "23P01": new ApiError(409, "double_booked", "That practitioner already has an appointment at that time."),
  "23514": new ApiError(422, "validation_error", "That practitioner, patient or request cannot be used for this appointment."),
  "23503": new ApiError(422, "validation_error", "That patient, location or practitioner does not belong to this practice."),
  "42501": new ApiError(403, "forbidden", "You cannot book appointments at that location."),
};

/** GET /api/appointments?from=&to=&locationId=&practitionerId=&patientId=&status= — the calendar (max 62 days). */
export function GET(req: Request) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "appointments.view" });
    return ok(await listAppointments(supabase, practiceId, parseQuery(appointmentListQuery, req.url)));
  });
}

/**
 * POST /api/appointments — book an appointment (appointments.manage). The practice comes from the session;
 * row-level security also checks the user may work at that location. Notes are administrative only.
 */
export function POST(req: Request) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "appointments.manage" });
    const b = appointmentCreateSchema.parse(await readJson(req));
    const { data, error } = await supabase.from("appointments").insert({
      practice_id: practiceId, patient_id: b.patientId, location_id: b.locationId, practitioner_id: b.practitionerId,
      appointment_type: b.appointmentType, starts_at: b.startsAt, ends_at: b.endsAt, notes: b.notes, request_id: b.requestId,
    }).select("id").single();
    if (error) return rethrow(error, appointmentErrors);
    return ok(await getAppointment(supabase, practiceId, (data as { id: string }).id), 201);
  });
}
