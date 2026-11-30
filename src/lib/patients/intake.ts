import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { decideIntake, type ExistingPatient, type IncomingPatient, type RankedCandidate } from "./matching";
import { normaliseEmail, normalisePhone } from "./normalise";

/**
 * Bringing a person into a practice's patient list without creating duplicates.
 *
 *   findCandidates   practice-scoped lookup of anyone who might be the same person
 *   intakePatient    decide (matching.ts), then create / link / queue for review
 *
 * Two modes:
 *   interactive  staff typing a patient: NOTHING is written when a possible duplicate exists; the
 *                candidates are returned so the person can confirm or pick one.
 *   batch        imports and syncs: a certain match is linked (blanks filled, nothing overwritten),
 *                an uncertain one waits in the review queue, no match creates the patient. Needs a
 *                client allowed to write reviews (the service-role client, run by the server).
 *
 * Every query is filtered by practice_id, so matching can never cross a tenant boundary, whatever
 * client is used.
 */

export type IntakeSource = "manual" | "csv_import" | "pms_sync";

export type IntakeResult =
  | { outcome: "created"; patientId: string }
  | { outcome: "linked"; patientId: string; filled: string[]; conflicts: string[] }
  | { outcome: "review"; candidates: RankedCandidate[]; reviewId?: string };

const MAX_CANDIDATES = 50;
const escapeLike = (v: string) => v.replace(/[\\%_]/g, (c) => `\\${c}`);

function must<T>(r: { data: T; error: { message: string } | null }): T {
  if (r.error) throw new Error(r.error.message);
  return r.data;
}

/** The record in the shape the SQL functions expect (snake_case jsonb). */
export function toPayload(incoming: IncomingPatient, source: IntakeSource, status?: string) {
  const clean = (v: string | null | undefined) => (v && v.trim() ? v.trim() : null);
  return {
    first_name: clean(incoming.firstName), last_name: clean(incoming.lastName), date_of_birth: clean(incoming.dateOfBirth),
    mobile: clean(incoming.mobile), phone: clean(incoming.phone), email: clean(incoming.email),
    external_system: clean(incoming.externalSystem)?.toLowerCase() ?? null, external_id: clean(incoming.externalId),
    status: status ?? "active", source,
  };
}

/** Everyone in this practice who might be the same person as `incoming`, with the data matching needs. */
export async function findCandidates(db: SupabaseClient, practiceId: string, incoming: IncomingPatient): Promise<ExistingPatient[]> {
  const ids = new Set<string>();
  const add = (rows: { id?: string; patient_id?: string }[] | null) => { for (const r of rows ?? []) ids.add((r.patient_id ?? r.id) as string); };

  const phones = [incoming.mobile, incoming.phone].map(normalisePhone).filter((v): v is string => Boolean(v));
  const email = normaliseEmail(incoming.email);
  const contactValues = [...phones, ...(email ? [email] : [])];
  const system = incoming.externalSystem?.trim().toLowerCase();
  const ext = incoming.externalId?.trim();
  const last = incoming.lastName?.trim();

  const lookups: PromiseLike<void>[] = [];
  if (system && ext) {
    lookups.push(db.from("patient_external_ids").select("patient_id").eq("practice_id", practiceId).eq("system", system).eq("external_id", ext).limit(MAX_CANDIDATES).then((r) => add(must(r))));
    // Same system, any id: a different record number for a name/DOB match is useful context (and blocks a wrong link).
  }
  if (contactValues.length) {
    lookups.push(db.from("patient_contacts").select("patient_id").eq("practice_id", practiceId).in("normalised_value", contactValues).limit(MAX_CANDIDATES).then((r) => add(must(r))));
  }
  if (phones.length) {
    lookups.push(db.from("patients").select("id").eq("practice_id", practiceId).in("wa_id", phones).limit(MAX_CANDIDATES).then((r) => add(must(r))));
  }
  if (incoming.dateOfBirth) {
    lookups.push(db.from("patients").select("id").eq("practice_id", practiceId).eq("date_of_birth", incoming.dateOfBirth).limit(MAX_CANDIDATES).then((r) => add(must(r))));
  }
  if (last) {
    lookups.push(db.from("patients").select("id").eq("practice_id", practiceId).ilike("last_name", escapeLike(last)).limit(MAX_CANDIDATES).then((r) => add(must(r))));
  }
  await Promise.all(lookups);
  if (ids.size === 0) return [];

  const list = [...ids].slice(0, MAX_CANDIDATES);
  const [patients, contacts, externals] = await Promise.all([
    db.from("patients").select("id, first_name, last_name, name, date_of_birth, wa_id, status").eq("practice_id", practiceId).in("id", list),
    db.from("patient_contacts").select("patient_id, kind, normalised_value").eq("practice_id", practiceId).in("patient_id", list),
    db.from("patient_external_ids").select("patient_id, system, external_id").eq("practice_id", practiceId).in("patient_id", list),
  ]);
  const pRows = must(patients) as { id: string; first_name: string | null; last_name: string | null; name: string | null; date_of_birth: string | null; wa_id: string | null; status: string }[];
  const cRows = must(contacts) as { patient_id: string; kind: string; normalised_value: string }[];
  const eRows = must(externals) as { patient_id: string; system: string; external_id: string }[];

  return pRows.map((p) => ({
    id: p.id, firstName: p.first_name, lastName: p.last_name, name: p.name, dateOfBirth: p.date_of_birth, waId: p.wa_id, status: p.status,
    phones: cRows.filter((c) => c.patient_id === p.id && c.kind !== "email").map((c) => c.normalised_value),
    emails: cRows.filter((c) => c.patient_id === p.id && c.kind === "email").map((c) => c.normalised_value),
    externalIds: eRows.filter((e) => e.patient_id === p.id).map((e) => ({ system: e.system, externalId: e.external_id })),
  }));
}

export async function intakePatient(
  db: SupabaseClient,
  practiceId: string,
  incoming: IncomingPatient,
  opts: { source: IntakeSource; mode: "interactive" | "batch"; status?: string },
): Promise<IntakeResult> {
  const candidates = await findCandidates(db, practiceId, incoming);
  const decision = decideIntake(incoming, candidates);
  const payload = toPayload(incoming, opts.source, opts.status);

  if (decision.action === "create") {
    return { outcome: "created", patientId: await createFromPayload(db, practiceId, payload) };
  }

  if (opts.mode === "interactive") {
    // Staff are present: never decide for them, even when the match looks certain.
    const ranked = decision.action === "link" ? [decision.match] : decision.candidates;
    return { outcome: "review", candidates: ranked };
  }

  if (decision.action === "link") {
    const r = must(await db.rpc("upsert_patient_from_payload", { p_practice_id: practiceId, p_payload: payload, p_target: decision.patientId })) as { filled: string[]; conflicts: string[] };
    return { outcome: "linked", patientId: decision.patientId, filled: r.filled, conflicts: r.conflicts };
  }

  const review = must(await db.from("patient_match_reviews").insert({
    practice_id: practiceId, source: opts.source, incoming: payload,
    candidates: decision.candidates.map((c) => ({ patient_id: c.patient.id, score: c.score, reasons: c.reasons })),
  }).select("id").single()) as { id: string };
  return { outcome: "review", candidates: decision.candidates, reviewId: review.id };
}

async function createFromPayload(db: SupabaseClient, practiceId: string, payload: ReturnType<typeof toPayload>): Promise<string> {
  const r = must(await db.rpc("upsert_patient_from_payload", { p_practice_id: practiceId, p_payload: payload, p_target: null })) as { patient_id: string };
  return r.patient_id;
}

/** Create a patient the person has confirmed is not a duplicate. */
export const createConfirmedPatient = createFromPayload;
