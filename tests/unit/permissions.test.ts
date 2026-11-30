import { describe, it, expect } from "vitest";
import { PERMISSIONS, PRACTICE_ROLES, ROLES, ROLE_PERMISSIONS, can, isRole, roleHasPermission } from "@/lib/auth/permissions";

describe("permission matrix invariants", () => {
  it("every role has at least one permission and only known permissions", () => {
    for (const role of ROLES) {
      expect(ROLE_PERMISSIONS[role].length, role).toBeGreaterThan(0);
      for (const p of ROLE_PERMISSIONS[role]) expect(PERMISSIONS).toContain(p);
    }
  });

  it("the organisation owner has everything; the practice manager everything except organisation.manage", () => {
    expect([...ROLE_PERMISSIONS.organisation_owner].sort()).toEqual([...PERMISSIONS].sort());
    expect(PERMISSIONS.filter((p) => !roleHasPermission("practice_manager", p)).sort()).toEqual(["knowledge.clinical_review", "organisation.manage"]);
  });

  it("administrative powers belong to managers and owners only", () => {
    for (const p of ["organisation.manage", "practice.manage", "members.manage", "locations.manage", "knowledge.edit", "knowledge.publish", "automations.manage", "integrations.manage", "audit.view"] as const) {
      for (const role of ["dentist", "receptionist", "admin_staff"] as const) expect(roleHasPermission(role, p), `${role} ${p}`).toBe(false);
    }
  });

  it("clinical documents are limited to dentists, managers and owners", () => {
    expect(ROLES.filter((r) => roleHasPermission(r, "documents.clinical")).sort()).toEqual(["dentist", "organisation_owner", "practice_manager"]);
  });

  it("nobody but managers and owners can export or erase patient data", () => {
    for (const p of ["patients.export", "patients.delete"] as const) expect(ROLES.filter((r) => roleHasPermission(r, p)).sort()).toEqual(["organisation_owner", "practice_manager"]);
  });

  it("only clinicians (dentists) and organisation owners confirm clinical wording", () => {
    expect(ROLES.filter((r) => roleHasPermission(r, "knowledge.clinical_review")).sort()).toEqual(["dentist", "organisation_owner"]);
  });

  it("every role may read knowledge so the team can see what the assistant is told", () => {
    for (const role of ROLES) expect(roleHasPermission(role, "knowledge.view")).toBe(true);
  });

  it("organisation_owner is not assignable as a practice role", () => {
    expect(PRACTICE_ROLES).not.toContain("organisation_owner");
    expect([...PRACTICE_ROLES].sort()).toEqual(ROLES.filter((r) => r !== "organisation_owner").sort());
  });

  it("can() and isRole() behave", () => {
    expect(can({ role: "receptionist" }, "conversations.reply")).toBe(true);
    expect(can({ role: "receptionist" }, "knowledge.publish")).toBe(false);
    expect(isRole("dentist")).toBe(true);
    expect(isRole("owner")).toBe(false);
    expect(isRole(undefined)).toBe(false);
  });
});
