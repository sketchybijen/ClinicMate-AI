import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { intakePatient } from "@/lib/patients/intake";
import { createImportStore } from "@/lib/database/imports";

/**
 * Working through a staged import.
 *
 * Every row goes through the same duplicate-safe intake engine staff use, in `batch` mode:
 * a certain match is linked (blanks filled, nothing overwritten), an uncertain one waits in the
 * review queue for a person, and only a clear non-match creates a patient. One bad row is recorded
 * and the run carries on; the run itself only fails if the whole thing cannot proceed.
 *
 * Imported records are never consent to contact anyone (`source: "csv_import"`), and nothing is
 * messaged as a result of an import.
 */
export const IMPORT_BATCH_SIZE = 50;

export interface ImportRunSummary { runId: string; practiceId: string | null; processed: number; done: boolean }

export async function processImportBatch(
  db: SupabaseClient, runId: string, opts: { batchSize?: number } = {},
): Promise<ImportRunSummary> {
  const store = createImportStore(db);
  const run = await store.run(runId);
  if (!run) return { runId, practiceId: null, processed: 0, done: true };
  const { practiceId } = run;
  const source = run.kind === "pms_patients" ? "pms_sync" : "csv_import";

  const rows = await store.claim(runId, opts.batchSize ?? IMPORT_BATCH_SIZE);
  if (rows.length === 0) {
    await store.finish(runId, "completed");
    return { runId, practiceId, processed: 0, done: true };
  }

  for (const row of rows) {
    try {
      const p = row.payload ?? {};
      const result = await intakePatient(db, practiceId, {
        firstName: p.firstName ?? null, lastName: p.lastName ?? null, dateOfBirth: p.dateOfBirth ?? null,
        mobile: p.mobile ?? null, phone: p.phone ?? null, email: p.email ?? null,
        externalSystem: p.externalSystem ?? (source === "pms_sync" ? "pms" : "csv"), externalId: p.externalId ?? null,
      }, { source, mode: "batch", status: "active" });
      await store.record(row.id, result.outcome === "created" ? "created" : result.outcome === "linked" ? "linked" : "review");
    } catch (err) {
      // The reason is kept, the values are not: the staged row is cleared as it is recorded.
      await store.record(row.id, "failed", err instanceof Error ? err.message : "could not be imported");
    }
  }
  return { runId, practiceId, processed: rows.length, done: false };
}
