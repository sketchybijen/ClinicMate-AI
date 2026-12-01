/**
 * Roles and permissions. This is the typed mirror of the `roles`, `permissions` and
 * `role_permissions` tables seeded in migration 20261130000010. The database is what actually
 * enforces access (RLS calls has_practice_permission); this file gives route handlers and the UI
 * the same answers without a round trip. tests/db/tenancy.test.ts fails if the two ever differ.
 *
 * Pure module: no server-only imports, so client components may import it for UI gating.
 * Never use it as the only protection for data: hiding a button is not access control.
 */

export const ROLES = ["organisation_owner", "practice_manager", "dentist", "receptionist", "admin_staff"] as const;
export type Role = (typeof ROLES)[number];

/** Roles that can be assigned to a practice member (organisation owners live at organisation level). */
export const PRACTICE_ROLES = ["practice_manager", "dentist", "receptionist", "admin_staff"] as const;
export type PracticeRole = (typeof PRACTICE_ROLES)[number];

export const ROLE_LABELS: Record<Role, string> = {
  organisation_owner: "Organisation owner",
  practice_manager: "Practice manager",
  dentist: "Dentist",
  receptionist: "Receptionist",
  admin_staff: "Administrative staff",
};

export const PERMISSIONS = [
  "organisation.manage",
  "practice.manage",
  "members.manage",
  "locations.manage",
  "knowledge.view",
  "knowledge.edit",
  "knowledge.publish",
  "knowledge.clinical_review",
  "conversations.view",
  "conversations.reply",
  "conversations.manage",
  "patients.view",
  "patients.edit",
  "patients.export",
  "patients.import",
  "patients.delete",
  "appointments.view",
  "appointments.manage",
  "documents.view",
  "documents.upload",
  "documents.clinical",
  "automations.manage",
  "integrations.manage",
  "audit.view",
  "templates.manage",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const ALL: readonly Permission[] = PERMISSIONS;

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  organisation_owner: ALL,
  // A manager who is not a clinician does not confirm clinical wording.
  practice_manager: ALL.filter((p) => p !== "organisation.manage" && p !== "knowledge.clinical_review"),
  dentist: [
    "knowledge.view", "knowledge.clinical_review", "conversations.view", "patients.view", "patients.edit", "appointments.view",
    "documents.view", "documents.upload", "documents.clinical",
  ],
  receptionist: [
    "knowledge.view", "conversations.view", "conversations.reply", "conversations.manage",
    "patients.view", "patients.edit", "appointments.view", "appointments.manage",
    "documents.view", "documents.upload",
  ],
  admin_staff: [
    "knowledge.view", "conversations.view", "patients.view", "patients.edit", "appointments.view",
    "documents.view", "documents.upload",
  ],
};

export function roleHasPermission(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

export const isRole = (v: unknown): v is Role => typeof v === "string" && (ROLES as readonly string[]).includes(v);

/** Convenience for anything carrying a role (e.g. the request's AuthContext). */
export const can = (subject: { role: Role }, permission: Permission) => roleHasPermission(subject.role, permission);
