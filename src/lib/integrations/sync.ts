import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { decryptSecret } from "@/lib/security/crypto";
import { AdapterError, getAdapter, type ExternalPatient } from "./adapter";

/**
 * Pulling patients from a practice management system.
 *
 * The adapter fetches; everything after that is the staged import machinery, so a sync is
 * duplicate-safe, resumable and auditable in exactly the way a CSV import is. A sync never writes
 * back to the external system and never treats what it finds as consent to contact anyone.
 */
export const SYNC_PAGE_SIZE = 500;

const must = <T extends { error: { message: string } | null }>(r: T): T => { if (r.error) throw new Error(r.error.message); return r; };

export interface IntegrationRow {
  id: string; practice_id: string; provider: string; status: string;
  settings: Record<string, unknown>; credentials_encrypted: string | null;
  sync_patients: boolean; last_sync_at: string | null;
}

export async function loadIntegration(db: SupabaseClient, practiceId: string, provider: string): Promise<IntegrationRow | null> {
  const { data } = must(await db.from("integrations")
    .select("id, practice_id, provider, status, settings, credentials_encrypted, sync_patients, last_sync_at")
    .eq("practice_id", practiceId).eq("provider", provider).maybeSingle().overrideTypes<IntegrationRow>());
  return data ?? null;
}

/** Credentials are decrypted only here, for one call, and never logged or returned. */
export function adapterContext(row: IntegrationRow) {
  let credentials: Record<string, string> = {};
  if (row.credentials_encrypted) {
    try {
      credentials = JSON.parse(decryptSecret(row.credentials_encrypted)) as Record<string, string>;
    } catch {
      throw new AdapterError("The saved credentials could not be read. Enter them again.");
    }
  }
  return { credentials, settings: row.settings ?? {} };
}

export const toImportRow = (p: ExternalPatient) => ({
  firstName: p.firstName ?? null,
  lastName: p.lastName ?? null,
  dateOfBirth: p.dateOfBirth ?? null,
  mobile: p.mobile ?? null,
  phone: p.phone ?? null,
  email: p.email ?? null,
  externalId: p.externalId,
  externalSystem: "pms",
});

export interface SyncResult { outcome: "started" | "nothing" | "failed"; runId?: string; records?: number; message?: string }

/**
 * One sync: fetch what changed, stage it, and let the import job work through it.
 * `startedBy` is the person who asked for it, or null for the scheduled run.
 */
export async function syncIntegration(
  db: SupabaseClient, row: IntegrationRow, opts: { startedBy?: string | null; limit?: number } = {},
): Promise<SyncResult> {
  if (row.status !== "connected" || !row.credentials_encrypted) {
    return { outcome: "failed", message: "That system is not connected yet" };
  }
  if (!row.sync_patients) return { outcome: "nothing", message: "Patient sync is switched off" };

  try {
    const adapter = getAdapter(row.provider);
    const patients = await adapter.listPatients(adapterContext(row), row.last_sync_at, opts.limit ?? SYNC_PAGE_SIZE);
    if (patients.length === 0) {
      must(await db.rpc("record_integration_sync", { p_integration_id: row.id, p_run_id: null, p_error: null }));
      return { outcome: "nothing", records: 0 };
    }

    const { data } = must(await db.rpc("start_import_run", {
      p_practice_id: row.practice_id,
      p_file_name: `${row.provider} sync`,
      p_mapping: {},
      p_rows: patients.map(toImportRow),
      p_started_by: opts.startedBy ?? null,
      p_kind: "pms_patients",
    }));
    const runId = data as string;
    must(await db.rpc("record_integration_sync", { p_integration_id: row.id, p_run_id: runId, p_error: null }));
    return { outcome: "started", runId, records: patients.length };
  } catch (err) {
    const message = err instanceof Error ? err.message : "The sync failed";
    must(await db.rpc("record_integration_sync", { p_integration_id: row.id, p_run_id: null, p_error: message }));
    return { outcome: "failed", message };
  }
}
