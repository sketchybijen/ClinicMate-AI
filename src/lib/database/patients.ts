import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ROLE_LABELS, isRole } from "@/lib/auth/permissions";
import {
  type AuditDto, type ConsentDto, type ContactDto, type ExternalIdDto, type LeadDto, type PatientDetail, type PatientListItem,
  type PreferencesDto, type ReviewDto, type TaskDto, type TeamMemberDto, type TimelineEventDto,
} from "@/lib/patients/dto";
import { displayName } from "@/lib/patients/normalise";

/**
 * Reads for the patient CRM, shared by the API routes and the server-rendered screens. Every
 * function takes the signed-in user's client, so Row Level Security decides what comes back; the
 * practice id is always applied as an explicit filter as well (defence in depth, and so a missing
 * row is reported as "not found" rather than "empty").
 */

function must<T>(r: { data: T; error: { message: string } | null }): T {
  if (r.error) throw new Error(r.error.message);
  return r.data;
}

type Row = Record<string, unknown>;
const str = (v: unknown) => (v == null ? null : String(v));

export async function listPatients(
  db: SupabaseClient, practiceId: string, opts: { q?: string; status?: string; limit: number; offset: number },
): Promise<PatientListItem[]> {
  const rows = must(await db.rpc("search_patients", {
    p_practice_id: practiceId, p_query: opts.q ?? null, p_status: opts.status ?? null, p_limit: opts.limit, p_offset: opts.offset,
  })) as Row[] | null;
  return (rows ?? []).map((r) => ({
    id: r.id as string, displayName: r.display_name as string, firstName: str(r.first_name), lastName: str(r.last_name),
    dateOfBirth: str(r.date_of_birth), status: r.status as PatientListItem["status"], source: r.source as PatientListItem["source"],
    optedOut: Boolean(r.opted_out), primaryPhone: str(r.primary_phone), primaryEmail: str(r.primary_email), lastMessageAt: str(r.last_message_at),
  }));
}

const TASK_COLUMNS = "id, patient_id, lead_id, title, description, kind, priority, status, due_at, assigned_to, assigned_practitioner_id, origin, completed_at, created_at, patients(first_name, last_name, name, wa_id)";

function toTask(r: Row): TaskDto {
  const p = r.patients as { first_name: string | null; last_name: string | null; name: string | null; wa_id: string | null } | null;
  return {
    id: r.id as string, patientId: str(r.patient_id), leadId: str(r.lead_id), title: r.title as string, description: str(r.description),
    kind: r.kind as string, priority: r.priority as TaskDto["priority"], status: r.status as TaskDto["status"], dueAt: str(r.due_at),
    assignedTo: str(r.assigned_to), assignedPractitionerId: str(r.assigned_practitioner_id),
    origin: (r.origin as TaskDto["origin"]) ?? "staff",
    completedAt: str(r.completed_at), createdAt: r.created_at as string,
    patientName: p ? displayName({ firstName: p.first_name, lastName: p.last_name, name: p.name, waId: p.wa_id }) : null,
  };
}

export async function getPatientDetail(db: SupabaseClient, practiceId: string, patientId: string): Promise<PatientDetail | null> {
  const patient = must(await db.from("patients")
    .select("id, first_name, last_name, preferred_name, name, date_of_birth, status, source, wa_id, opted_out, opted_out_at, created_at")
    .eq("practice_id", practiceId).eq("id", patientId).maybeSingle()) as Row | null;
  if (!patient) return null;

  const [contacts, prefs, externals, consent, leads, activities, tasks, conv] = await Promise.all([
    db.from("patient_contacts").select("id, kind, value, is_primary, label, source").eq("patient_id", patientId).order("kind").order("is_primary", { ascending: false }).order("created_at"),
    db.from("patient_preferences").select("preferred_channel, preferred_language, preferred_location_id, contact_notes").eq("patient_id", patientId).maybeSingle(),
    db.from("patient_external_ids").select("id, system, external_id, source_of_truth, sync_status, last_synced_at, last_error").eq("patient_id", patientId).order("system"),
    db.rpc("patient_consent_overview", { p_patient_id: patientId }),
    db.from("leads").select("id, interest, source, status, assigned_to, location_id, last_contact_at, closed_at, created_at").eq("patient_id", patientId).order("created_at", { ascending: false }),
    db.from("lead_activities").select("id, lead_id, kind, body, created_by, created_at, leads!inner(patient_id)").eq("leads.patient_id", patientId).order("created_at", { ascending: false }),
    db.from("follow_up_tasks").select(TASK_COLUMNS).eq("practice_id", practiceId).eq("patient_id", patientId).order("created_at", { ascending: false }),
    db.from("conversations").select("id").eq("practice_id", practiceId).eq("patient_id", patientId).maybeSingle(),
  ]);

  const activityRows = (must(activities) as Row[] | null) ?? [];
  const waId = str(patient.wa_id);
  return {
    id: patient.id as string,
    displayName: displayName({ firstName: str(patient.first_name), lastName: str(patient.last_name), name: str(patient.name), waId }),
    firstName: str(patient.first_name), lastName: str(patient.last_name), preferredName: str(patient.preferred_name),
    dateOfBirth: str(patient.date_of_birth), status: patient.status as PatientDetail["status"], source: patient.source as PatientDetail["source"],
    waId, optedOut: Boolean(patient.opted_out), optedOutAt: str(patient.opted_out_at), createdAt: patient.created_at as string,
    conversationId: str((must(conv) as Row | null)?.id),
    contacts: ((must(contacts) as Row[] | null) ?? []).map((c): ContactDto => ({ id: c.id as string, kind: c.kind as ContactDto["kind"], value: c.value as string, isPrimary: Boolean(c.is_primary), label: str(c.label), source: c.source as string })),
    preferences: ((p): PreferencesDto | null => p ? { preferredChannel: p.preferred_channel as PreferencesDto["preferredChannel"], preferredLanguage: str(p.preferred_language), preferredLocationId: str(p.preferred_location_id), contactNotes: str(p.contact_notes) } : null)(must(prefs) as Row | null),
    externalIds: ((must(externals) as Row[] | null) ?? []).map((e): ExternalIdDto => ({ id: e.id as string, system: e.system as string, externalId: e.external_id as string, sourceOfTruth: e.source_of_truth as ExternalIdDto["sourceOfTruth"], syncStatus: e.sync_status as ExternalIdDto["syncStatus"], lastSyncedAt: str(e.last_synced_at), lastError: str(e.last_error) })),
    consent: ((must(consent) as Row[] | null) ?? []).map((c): ConsentDto => ({ purpose: c.purpose as string, channel: c.channel as string, status: c.status as ConsentDto["status"], source: c.source as string, recordedAt: c.recorded_at as string })),
    leads: ((must(leads) as Row[] | null) ?? []).map((l): LeadDto => ({
      id: l.id as string, interest: str(l.interest), source: l.source as string, status: l.status as LeadDto["status"], assignedTo: str(l.assigned_to), locationId: str(l.location_id),
      lastContactAt: str(l.last_contact_at), closedAt: str(l.closed_at), createdAt: l.created_at as string,
      activities: activityRows.filter((a) => a.lead_id === l.id).map((a) => ({ id: a.id as string, kind: a.kind as string, body: str(a.body), createdBy: str(a.created_by), createdAt: a.created_at as string })),
    })),
    tasks: ((must(tasks) as Row[] | null) ?? []).map(toTask),
  };
}

export async function getTimeline(db: SupabaseClient, patientId: string, opts: { limit: number; offset: number }): Promise<TimelineEventDto[]> {
  const rows = must(await db.rpc("patient_timeline", { p_patient_id: patientId, p_limit: opts.limit, p_offset: opts.offset })) as Row[] | null;
  return (rows ?? []).map((r) => ({
    occurredAt: r.occurred_at as string, kind: r.kind as string, title: r.title as string, detail: str(r.detail), refId: str(r.ref_id), actorUserId: str(r.actor_user_id),
  }));
}

export async function listTasks(
  db: SupabaseClient, practiceId: string, userId: string,
  opts: { status: "open" | "done" | "cancelled" | "all"; assignedTo?: string; patientId?: string; limit: number; offset: number },
): Promise<TaskDto[]> {
  let q = db.from("follow_up_tasks").select(TASK_COLUMNS).eq("practice_id", practiceId);
  if (opts.status !== "all") q = q.eq("status", opts.status);
  if (opts.assignedTo === "me") q = q.eq("assigned_to", userId);
  else if (opts.assignedTo === "unassigned") q = q.is("assigned_to", null);
  else if (opts.assignedTo) q = q.eq("assigned_to", opts.assignedTo);
  if (opts.patientId) q = q.eq("patient_id", opts.patientId);
  const rows = must(await q.order("priority", { ascending: true }).order("due_at", { ascending: true, nullsFirst: false }).order("created_at", { ascending: false })
    .range(opts.offset, opts.offset + opts.limit - 1)) as Row[] | null;
  // priority sorts alphabetically (high, low, normal); put high first, then normal, then low.
  const rank = { high: 0, normal: 1, low: 2 } as const;
  return (rows ?? []).map(toTask).sort((a, b) => rank[a.priority] - rank[b.priority]);
}

export async function listReviews(db: SupabaseClient, practiceId: string): Promise<ReviewDto[]> {
  const rows = (must(await db.from("patient_match_reviews").select("id, source, incoming, candidates, created_at")
    .eq("practice_id", practiceId).eq("status", "pending").order("created_at")) as Row[] | null) ?? [];
  const ids = [...new Set(rows.flatMap((r) => ((r.candidates as { patient_id: string }[]) ?? []).map((c) => c.patient_id)))];
  const patients = ids.length
    ? ((must(await db.from("patients").select("id, first_name, last_name, name, wa_id, date_of_birth, status").eq("practice_id", practiceId).in("id", ids)) as Row[] | null) ?? [])
    : [];
  const byId = new Map(patients.map((p) => [p.id as string, p]));
  return rows.map((r) => {
    const i = (r.incoming ?? {}) as Record<string, string | null>;
    return {
      id: r.id as string, source: r.source as string, createdAt: r.created_at as string,
      incoming: { firstName: i.first_name ?? null, lastName: i.last_name ?? null, dateOfBirth: i.date_of_birth ?? null, mobile: i.mobile ?? null, phone: i.phone ?? null, email: i.email ?? null, externalSystem: i.external_system ?? null, externalId: i.external_id ?? null },
      candidates: ((r.candidates as { patient_id: string; score: number; reasons: string[] }[]) ?? []).flatMap((c) => {
        const p = byId.get(c.patient_id);
        if (!p) return [];
        return [{ patientId: c.patient_id, displayName: displayName({ firstName: str(p.first_name), lastName: str(p.last_name), name: str(p.name), waId: str(p.wa_id) }), dateOfBirth: str(p.date_of_birth), status: p.status as string, score: c.score, reasons: c.reasons }];
      }),
    };
  });
}

export async function listAudit(
  db: SupabaseClient, practiceId: string, opts: { entityType?: string; entityId?: string; action?: string; limit: number; offset: number },
): Promise<AuditDto[]> {
  let q = db.from("audit_logs").select("id, created_at, actor_user_id, actor_type, action, entity_type, entity_id, metadata").eq("practice_id", practiceId);
  if (opts.entityType) q = q.eq("entity_type", opts.entityType);
  if (opts.entityId) q = q.eq("entity_id", opts.entityId);
  if (opts.action) q = q.eq("action", opts.action);
  const rows = (must(await q.order("created_at", { ascending: false }).order("id", { ascending: false }).range(opts.offset, opts.offset + opts.limit - 1)) as Row[] | null) ?? [];
  const actorIds = [...new Set(rows.map((r) => r.actor_user_id as string | null).filter((v): v is string => Boolean(v)))];
  const users = actorIds.length ? ((must(await db.from("users").select("id, full_name, email").in("id", actorIds)) as Row[] | null) ?? []) : [];
  const names = new Map(users.map((u) => [u.id as string, (str(u.full_name) ?? str(u.email)) as string | null]));
  return rows.map((r) => ({
    id: r.id as string, createdAt: r.created_at as string, actorUserId: str(r.actor_user_id), actorName: r.actor_user_id ? names.get(r.actor_user_id as string) ?? null : null,
    actorType: r.actor_type as AuditDto["actorType"], action: r.action as string, entityType: r.entity_type as string, entityId: str(r.entity_id),
    metadata: (r.metadata ?? {}) as Record<string, unknown>,
  }));
}

/** Everyone who can work in this practice (for assignee pickers): its members plus organisation owners. */
export async function listTeam(db: SupabaseClient, practiceId: string, organisationId: string): Promise<TeamMemberDto[]> {
  const [members, owners] = await Promise.all([
    db.from("practice_members").select("user_id, role, users(full_name, email)").eq("practice_id", practiceId).eq("status", "active"),
    db.from("organisation_members").select("user_id, role, users(full_name, email)").eq("organisation_id", organisationId),
  ]);
  const rows = [...((must(owners) as Row[] | null) ?? []), ...((must(members) as Row[] | null) ?? [])];
  return rows.map((r) => {
    const u = r.users as { full_name: string | null; email: string } | null;
    const role = r.role as string;
    return { userId: r.user_id as string, name: u?.full_name ?? null, email: u?.email ?? "", role, roleLabel: isRole(role) ? ROLE_LABELS[role] : role };
  }).sort((a, b) => (a.name ?? a.email).localeCompare(b.name ?? b.email));
}

/** Record that the signed-in user opened a patient record (read access is audited). */
export async function logPatientView(db: SupabaseClient, practiceId: string, patientId: string) {
  must(await db.rpc("record_audit_event", { p_practice_id: practiceId, p_action: "patient.view", p_entity_type: "patient", p_entity_id: patientId, p_metadata: {} }));
}
