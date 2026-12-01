import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

export interface ImportRunDto {
  id: string; fileName: string; status: string; totalRows: number; processedRows: number;
  created: number; linked: number; review: number; failed: number;
  errors: { row: number; error: string }[]; startedAt: string | null; finishedAt: string | null; createdAt: string;
}
type Row = {
  id: string; file_name: string; status: string; total_rows: number; processed_rows: number;
  created_count: number; linked_count: number; review_count: number; failed_count: number;
  errors: { row: number; error: string }[]; started_at: string | null; finished_at: string | null; created_at: string;
};
const COLUMNS = "id, file_name, status, total_rows, processed_rows, created_count, linked_count, review_count, failed_count, errors, started_at, finished_at, created_at";

export const toImportRunDto = (r: Row): ImportRunDto => ({
  id: r.id, fileName: r.file_name, status: r.status, totalRows: r.total_rows, processedRows: r.processed_rows,
  created: r.created_count, linked: r.linked_count, review: r.review_count, failed: r.failed_count,
  errors: r.errors ?? [], startedAt: r.started_at, finishedAt: r.finished_at, createdAt: r.created_at,
});

export async function listImportRuns(supabase: SupabaseClient, practiceId: string, limit: number): Promise<ImportRunDto[]> {
  const { data, error } = await supabase.from("import_runs").select(COLUMNS)
    .eq("practice_id", practiceId).order("created_at", { ascending: false }).limit(limit).overrideTypes<Row[]>();
  if (error) throw error;
  return (data ?? []).map(toImportRunDto);
}

export async function getImportRun(supabase: SupabaseClient, practiceId: string, id: string): Promise<ImportRunDto | null> {
  const { data, error } = await supabase.from("import_runs").select(COLUMNS)
    .eq("practice_id", practiceId).eq("id", id).maybeSingle().overrideTypes<Row>();
  if (error) throw error;
  return data ? toImportRunDto(data) : null;
}

const must = <T extends { error: { message: string } | null }>(r: T): T => { if (r.error) throw new Error(r.error.message); return r; };

/** The staging area an import job works through (service-role client). */
export function createImportStore(db: SupabaseClient) {
  return {
    async claim(runId: string, limit: number) {
      const { data } = must(await db.rpc("claim_import_rows", { p_run_id: runId, p_limit: limit }));
      return (data ?? []) as { id: string; row_number: number; payload: Record<string, string | null> }[];
    },
    async record(rowId: string, status: "created" | "linked" | "review" | "failed", error?: string) {
      must(await db.rpc("record_import_row", { p_row_id: rowId, p_status: status, p_error: error ?? null }));
    },
    async finish(runId: string, status: "completed" | "failed" | "cancelled", error?: string) {
      const { data } = must(await db.rpc("finish_import_run", { p_run_id: runId, p_status: status, p_error: error ?? null }));
      return data as Record<string, unknown>;
    },
    async run(runId: string): Promise<{ practiceId: string; kind: "patients" | "pms_patients" } | null> {
      const { data } = must(await db.from("import_runs").select("practice_id, kind").eq("id", runId).maybeSingle()
        .overrideTypes<{ practice_id: string; kind: "patients" | "pms_patients" }>());
      return data ? { practiceId: data.practice_id, kind: data.kind } : null;
    },
  };
}
