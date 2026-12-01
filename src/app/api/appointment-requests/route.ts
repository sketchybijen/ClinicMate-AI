import { requirePracticeContext } from "@/lib/api/auth";
import { handle } from "@/lib/api/route";
import { ok } from "@/lib/api/response";

export const dynamic = "force-dynamic";

type Row = {
  id: string; patient_id: string; customer_name: string; service_name: string; preferred_date: string; preferred_time: string;
  notes: string | null; status: string; created_at: string;
};

/**
 * GET /api/appointment-requests — requests the assistant collected that staff have not yet booked or closed
 * (appointments.view). The assistant never books: a person turns a request into an appointment.
 */
export function GET() {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "appointments.view" });
    const { data, error } = await supabase.from("appointment_requests")
      .select("id, patient_id, customer_name, service_name, preferred_date, preferred_time, notes, status, created_at")
      .eq("practice_id", practiceId).in("status", ["PENDING", "CONTACTED"]).order("created_at", { ascending: true }).limit(100)
      .overrideTypes<Row[]>();
    if (error) throw error;
    return ok((data ?? []).map((r) => ({
      id: r.id, patientId: r.patient_id, patientName: r.customer_name, service: r.service_name, preferredDate: r.preferred_date,
      preferredTime: r.preferred_time, notes: r.notes, status: r.status, createdAt: r.created_at,
    })));
  });
}
