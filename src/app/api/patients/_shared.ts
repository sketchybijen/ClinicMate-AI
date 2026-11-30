import type { SupabaseClient } from "@supabase/supabase-js";
import { ApiError, notFound } from "@/lib/api/errors";

/**
 * Small helpers shared by the patient CRM routes. (A file that is not named route.ts is never
 * routable, so this is safe inside the app directory.)
 */

export interface DbError { code?: string; message: string }

/**
 * Turn a Postgres error into the right API error. `map` is keyed by SQLSTATE; anything not listed
 * is rethrown and becomes a generic 500 (details logged server-side, never returned).
 */
export function rethrow(error: DbError, map: Record<string, ApiError>): never {
  const mapped = error.code ? map[error.code] : undefined;
  throw mapped ?? error;
}

export const conflictError = (message: string) => new ApiError(409, "conflict", message);
export const invalid = (message: string) => new ApiError(422, "validation_error", message);
export const forbiddenError = (message: string) => new ApiError(403, "forbidden", message);

/** 404 unless the patient exists in this practice (RLS and the explicit filter both apply). */
export async function ensurePatient(db: SupabaseClient, practiceId: string, patientId: string): Promise<void> {
  const { data, error } = await db.from("patients").select("id").eq("practice_id", practiceId).eq("id", patientId).maybeSingle();
  if (error) throw error;
  if (!data) throw notFound("Patient not found");
}

/** Drop undefined values (a PATCH only sends what the caller provided). */
export function defined<T extends Record<string, unknown>>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}
