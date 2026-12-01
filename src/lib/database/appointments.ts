import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { appointmentListQuery } from "@/lib/validation/appointments";
import type { ReminderPlan } from "@/lib/appointments/reminder";

export interface AppointmentDto {
  id: string; patientId: string; patientName: string | null; locationId: string; practitionerId: string | null;
  appointmentType: string; startsAt: string; endsAt: string; status: string; source: string; notes: string | null; cancelReason: string | null;
}
type Row = {
  id: string; patient_id: string; location_id: string; practitioner_id: string | null; appointment_type: string; starts_at: string; ends_at: string;
  status: string; source: string; notes: string | null; cancel_reason: string | null; patients: { name: string | null } | null;
};
export const toAppointmentDto = (r: Row): AppointmentDto => ({
  id: r.id, patientId: r.patient_id, patientName: r.patients?.name ?? null, locationId: r.location_id, practitionerId: r.practitioner_id,
  appointmentType: r.appointment_type, startsAt: r.starts_at, endsAt: r.ends_at, status: r.status, source: r.source, notes: r.notes, cancelReason: r.cancel_reason,
});
const COLUMNS = "id, patient_id, location_id, practitioner_id, appointment_type, starts_at, ends_at, status, source, notes, cancel_reason, patients(name)";

export async function listAppointments(supabase: SupabaseClient, practiceId: string, q: z.infer<typeof appointmentListQuery>): Promise<AppointmentDto[]> {
  let query = supabase.from("appointments").select(COLUMNS).eq("practice_id", practiceId)
    .lt("starts_at", q.to).gt("ends_at", q.from).order("starts_at", { ascending: true }).limit(q.limit);
  if (q.locationId) query = query.eq("location_id", q.locationId);
  if (q.practitionerId) query = query.eq("practitioner_id", q.practitionerId);
  if (q.patientId) query = query.eq("patient_id", q.patientId);
  if (q.status) query = query.eq("status", q.status);
  const { data, error } = await query.overrideTypes<Row[]>();
  if (error) throw error;
  return (data ?? []).map(toAppointmentDto);
}

export async function getAppointment(supabase: SupabaseClient, practiceId: string, id: string): Promise<AppointmentDto | null> {
  const { data, error } = await supabase.from("appointments").select(COLUMNS).eq("practice_id", practiceId).eq("id", id).maybeSingle().overrideTypes<Row>();
  if (error) throw error;
  return data ? toAppointmentDto(data) : null;
}

const must = <T extends { error: { message: string } | null }>(r: T): T => { if (r.error) throw new Error(r.error.message); return r; };

/** Reminder engine access (service-role client). */
export function createReminderStore(db: SupabaseClient) {
  return {
    async enqueueDue() {
      const { data } = must(await db.rpc("run_reminders"));
      return data as { enqueued: number; skipped: number };
    },
    async prepare(reminderId: string) {
      const { data } = must(await db.rpc("prepare_reminder", { p_reminder_id: reminderId }));
      return data as { action: "skip"; reason: string } | ({ action: "send"; channel: "whatsapp" | "email"; conversation_id: string } & ReminderPlan);
    },
    async queue(reminderId: string, conversationId: string, body: string) {
      const { data } = must(await db.rpc("queue_reminder_message", { p_reminder_id: reminderId, p_conversation_id: conversationId, p_body: body }));
      return data as { duplicate?: boolean; message_id?: string };
    },
  };
}
