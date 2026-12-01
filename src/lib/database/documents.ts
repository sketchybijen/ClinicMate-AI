import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { z } from "zod";
import type { documentListQuery } from "@/lib/validation/documents";

export interface DocumentDto {
  id: string; patientId: string | null; patientName: string | null; category: string; isClinical: boolean;
  title: string; fileName: string; mimeType: string; sizeBytes: number | null; status: string;
  source: string; uploadedBy: string | null; uploadedByName: string | null; createdAt: string;
}
type Row = {
  id: string; patient_id: string | null; category: string; is_clinical: boolean; title: string; file_name: string;
  mime_type: string; size_bytes: number | null; status: string; source: string; uploaded_by: string | null;
  created_at: string; patients: { name: string | null } | null;
};
// `documents` has two links to `users` (uploaded_by, deleted_by), so uploader names are looked up
// separately rather than embedded: an ambiguous embed would fail at runtime against PostgREST.
const COLUMNS = "id, patient_id, category, is_clinical, title, file_name, mime_type, size_bytes, status, source, uploaded_by, created_at, patients(name)";

export const toDocumentDto = (r: Row, names?: Map<string, string>): DocumentDto => ({
  id: r.id, patientId: r.patient_id, patientName: r.patients?.name ?? null, category: r.category, isClinical: r.is_clinical,
  title: r.title, fileName: r.file_name, mimeType: r.mime_type, sizeBytes: r.size_bytes, status: r.status,
  source: r.source, uploadedBy: r.uploaded_by,
  uploadedByName: r.uploaded_by ? names?.get(r.uploaded_by) ?? null : null, createdAt: r.created_at,
});

async function uploaderNames(supabase: SupabaseClient, ids: (string | null)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((v): v is string => Boolean(v)))];
  if (unique.length === 0) return new Map();
  const { data, error } = await supabase.from("users").select("id, full_name, email").in("id", unique)
    .overrideTypes<{ id: string; full_name: string | null; email: string | null }[]>();
  if (error) throw error;
  return new Map((data ?? []).map((u) => [u.id, u.full_name ?? u.email ?? "Someone"]));
}

/** Documents the signed-in user may see (row-level security hides clinical ones without the permission). */
export async function listDocuments(
  supabase: SupabaseClient, practiceId: string, q: z.infer<typeof documentListQuery>,
): Promise<DocumentDto[]> {
  let query = supabase.from("documents").select(COLUMNS)
    .eq("practice_id", practiceId).eq("status", "ready")
    .order("created_at", { ascending: false }).range(q.offset, q.offset + q.limit - 1);
  if (q.patientId) query = query.eq("patient_id", q.patientId);
  if (q.category) query = query.eq("category", q.category);
  if (q.scope === "practice") query = query.is("patient_id", null);
  if (q.scope === "patient" && !q.patientId) query = query.not("patient_id", "is", null);
  const { data, error } = await query.overrideTypes<Row[]>();
  if (error) throw error;
  const rows = data ?? [];
  const names = await uploaderNames(supabase, rows.map((r) => r.uploaded_by));
  return rows.map((r) => toDocumentDto(r, names));
}

export async function getDocument(supabase: SupabaseClient, practiceId: string, id: string): Promise<DocumentDto | null> {
  const { data, error } = await supabase.from("documents").select(COLUMNS)
    .eq("practice_id", practiceId).eq("id", id).maybeSingle().overrideTypes<Row>();
  if (error) throw error;
  if (!data) return null;
  return toDocumentDto(data, await uploaderNames(supabase, [data.uploaded_by]));
}

const must = <T extends { error: { message: string } | null }>(r: T): T => { if (r.error) throw new Error(r.error.message); return r; };

/** Storage housekeeping, run by the purge cron with the service-role client. */
export function createStorageCleanupStore(db: SupabaseClient) {
  return {
    async abandonStaleUploads(): Promise<number> {
      const { data } = must(await db.rpc("abandon_stale_uploads"));
      return Number(data ?? 0);
    },
    async pending(limit = 100) {
      const { data } = must(await db.from("storage_deletions").select("id, storage_path")
        .lt("attempts", 5).order("created_at", { ascending: true }).limit(limit)
        .overrideTypes<{ id: string; storage_path: string }[]>());
      return data ?? [];
    },
    async done(ids: string[]) {
      if (ids.length === 0) return;
      must(await db.from("storage_deletions").delete().in("id", ids));
    },
    async failed(ids: string[], message: string) {
      if (ids.length === 0) return;
      for (const id of ids) {
        const { data } = must(await db.from("storage_deletions").select("attempts").eq("id", id).maybeSingle()
          .overrideTypes<{ attempts: number }>());
        must(await db.from("storage_deletions").update({ attempts: (data?.attempts ?? 0) + 1, last_error: message.slice(0, 500) }).eq("id", id));
      }
    },
  };
}
