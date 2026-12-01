import { NextResponse } from "next/server";
import { requirePracticeContext } from "@/lib/api/auth";
import { handle, parseQuery } from "@/lib/api/route";
import { PATIENT_EXPORT_HEADERS, patientExportRow, toCsv } from "@/lib/imports/export";
import { patientExportQuery } from "@/lib/validation/imports";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Row = {
  id: string; first_name: string | null; last_name: string | null; date_of_birth: string | null;
  status: string; source: string; opted_out: boolean; created_at: string;
  patient_contacts: { kind: string; value: string; is_primary: boolean }[] | null;
};

/**
 * GET /api/patients/export?status=&limit= — the practice's patient list as a CSV download
 * (patients.export: managers and owners). One row per patient with their primary contact details.
 *
 * Cells that a spreadsheet would treat as a formula are written as text, so an export cannot become
 * an attack on whoever opens it. The export is recorded in the audit log.
 */
export function GET(req: Request) {
  return handle(async () => {
    const { supabase, practiceId, user } = await requirePracticeContext({ permission: "patients.export" });
    const q = parseQuery(patientExportQuery, req.url);

    let query = supabase.from("patients")
      .select("id, first_name, last_name, date_of_birth, status, source, opted_out, created_at, patient_contacts(kind, value, is_primary)")
      .eq("practice_id", practiceId).order("created_at", { ascending: true }).limit(q.limit);
    if (q.status !== "all") query = query.eq("status", q.status);
    const { data, error } = await query.overrideTypes<Row[]>();
    if (error) throw error;

    const rows = (data ?? []).map((p) => {
      const pick = (kinds: string[]) => {
        const matches = (p.patient_contacts ?? []).filter((c) => kinds.includes(c.kind));
        return (matches.find((c) => c.is_primary) ?? matches[0])?.value ?? null;
      };
      return patientExportRow({
        id: p.id, first_name: p.first_name, last_name: p.last_name, date_of_birth: p.date_of_birth,
        status: p.status, source: p.source, opted_out: p.opted_out, created_at: p.created_at,
        mobile: pick(["mobile"]), phone: pick(["phone", "landline", "work"]), email: pick(["email"]),
      });
    });

    // Audit first: an export that cannot be recorded is not handed over.
    const { error: logError } = await supabase.rpc("log_export", { p_practice_id: practiceId, p_kind: "patients_csv", p_count: rows.length });
    if (logError) throw logError;
    void user;

    const csv = toCsv([PATIENT_EXPORT_HEADERS], rows);
    const date = new Date().toISOString().slice(0, 10);
    return new NextResponse(csv, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="patients-${date}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  });
}
