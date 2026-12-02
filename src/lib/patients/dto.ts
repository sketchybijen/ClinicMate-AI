/**
 * The shapes the patient CRM API returns and the screens consume (camelCase; the database uses
 * snake_case). One definition so routes and screens cannot disagree. Dates are ISO strings.
 * Responses use the standard envelope: { data } or { error }.
 */

export interface PatientListItem {
  id: string;
  displayName: string;
  firstName: string | null;
  lastName: string | null;
  dateOfBirth: string | null;
  status: "enquiry" | "active" | "inactive" | "archived";
  source: "whatsapp" | "manual" | "csv_import" | "pms_sync";
  optedOut: boolean;
  primaryPhone: string | null;
  primaryEmail: string | null;
  lastMessageAt: string | null;
}

export interface ContactDto { id: string; kind: "mobile" | "phone" | "email"; value: string; isPrimary: boolean; label: string | null; source: string }
export interface PreferencesDto { preferredChannel: "whatsapp" | "email" | "phone" | "sms" | null; preferredLanguage: string | null; preferredLocationId: string | null; contactNotes: string | null }
export interface ExternalIdDto { id: string; system: string; externalId: string; sourceOfTruth: "clinicmate" | "external"; syncStatus: "synced" | "pending" | "error" | "conflict"; lastSyncedAt: string | null; lastError: string | null }
/** The EFFECTIVE position per purpose and channel (a withdrawal of all messages overrides earlier grants). */
export interface ConsentDto { purpose: string; channel: string; status: "granted" | "withdrawn"; source: string; recordedAt: string }
export interface ActivityDto { id: string; kind: string; body: string | null; createdBy: string | null; createdAt: string }
export interface LeadDto {
  id: string; interest: string | null; source: string; status: "new" | "contacted" | "awaiting_patient" | "booked" | "lost" | "closed";
  assignedTo: string | null; locationId: string | null; lastContactAt: string | null; closedAt: string | null; createdAt: string; activities: ActivityDto[];
}
export interface TaskDto {
  id: string; patientId: string | null; patientName: string | null; leadId: string | null; title: string; description: string | null;
  kind: string; priority: "low" | "normal" | "high"; status: "open" | "done" | "cancelled"; dueAt: string | null;
  assignedTo: string | null; assignedPractitionerId: string | null;
  /** Who created it: derived by the server, so a staff task can never pose as an automatic one. */
  origin: "staff" | "automation";
  completedAt: string | null; createdAt: string;
}

export interface PatientDetail {
  id: string; displayName: string; firstName: string | null; lastName: string | null; preferredName: string | null;
  dateOfBirth: string | null; status: PatientListItem["status"]; source: PatientListItem["source"];
  /** The WhatsApp number (digits, no +) if the patient has messaged us */
  waId: string | null; optedOut: boolean; optedOutAt: string | null; createdAt: string;
  conversationId: string | null;
  contacts: ContactDto[]; preferences: PreferencesDto | null; externalIds: ExternalIdDto[];
  consent: ConsentDto[]; leads: LeadDto[]; tasks: TaskDto[];
}

export interface TimelineEventDto { occurredAt: string; kind: string; title: string; detail: string | null; refId: string | null; actorUserId: string | null }

export interface MatchCandidateDto { patientId: string; displayName: string; dateOfBirth: string | null; status: string; score: number; reasons: string[] }
/** 409 body of POST /api/patients when possible duplicates exist: { error: { code: "possible_duplicate", details: MatchCandidateDto[] } } */
export interface ReviewDto {
  id: string; source: string; createdAt: string;
  incoming: { firstName: string | null; lastName: string | null; dateOfBirth: string | null; mobile: string | null; phone: string | null; email: string | null; externalSystem: string | null; externalId: string | null };
  candidates: MatchCandidateDto[];
}

export interface AuditDto { id: string; createdAt: string; actorUserId: string | null; actorName: string | null; actorType: "user" | "system" | "ai"; action: string; entityType: string; entityId: string | null; metadata: Record<string, unknown> }
export interface TeamMemberDto { userId: string; name: string | null; email: string; role: string; roleLabel: string }

const camel = (k: string) => k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
/** { first_name: "A" } -> { firstName: "A" } (shallow). Values are untouched. */
export function camelize<T = Record<string, unknown>>(row: Record<string, unknown>): T {
  return Object.fromEntries(Object.entries(row).map(([k, v]) => [camel(k), v])) as T;
}
