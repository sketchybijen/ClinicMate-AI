import "server-only";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { can, isRole, type Permission, type Role } from "@/lib/auth/permissions";
import { forbidden, unauthorized } from "./errors";

/** Cookie remembering which practice the user is working in. A preference only: see resolvePractice. */
export const ACTIVE_PRACTICE_COOKIE = "cm_practice";

export type LocationAccess = { all: true } | { all: false; locationIds: string[] };

export interface PracticeSummary {
  id: string;
  organisationId: string;
  name: string;
}

export interface AuthContext {
  user: Pick<User, "id" | "email">;
  /** User-scoped client: all queries run under this user's RLS. */
  supabase: SupabaseClient;
  /** Derived from the user's memberships, never taken from the request body or query string. */
  organisationId: string;
  practiceId: string;
  role: Role;
  /** Which locations of the practice this user may work with. */
  locationAccess: LocationAccess;
  /** Every practice this user can reach (for the practice switcher). */
  practices: PracticeSummary[];
}

/**
 * Build the caller's practice context from their memberships.
 *
 * Tenant isolation does not depend on this function being right: every query below runs under the
 * user's own RLS, so the database only ever returns practices and memberships the user really has.
 * The `preferredPracticeId` (from the active-practice cookie) is a hint: it is used only if it is
 * one of the practices RLS lets this user see, otherwise the first accessible practice is used.
 *
 * Returns null when the user has no practice yet (they still need onboarding).
 */
export async function loadPracticeContext(
  supabase: SupabaseClient,
  user: Pick<User, "id" | "email">,
  preferredPracticeId?: string | null,
): Promise<AuthContext | null> {
  const { data: rows, error } = await supabase
    .from("practices")
    .select("id, organisation_id, name")
    .order("created_at", { ascending: true });
  if (error) throw error;
  const practices: PracticeSummary[] = (rows ?? []).map((r) => ({ id: r.id, organisationId: r.organisation_id, name: r.name }));
  if (practices.length === 0) return null;

  const chosen = practices.find((p) => p.id === preferredPracticeId) ?? practices[0];

  const [orgRes, memberRes] = await Promise.all([
    supabase.from("organisation_members").select("role").eq("organisation_id", chosen.organisationId).eq("user_id", user.id).maybeSingle(),
    supabase.from("practice_members").select("id, role, all_locations").eq("practice_id", chosen.id).eq("user_id", user.id).eq("status", "active").maybeSingle(),
  ]);
  if (orgRes.error) throw orgRes.error;
  if (memberRes.error) throw memberRes.error;

  let role: Role;
  let locationAccess: LocationAccess = { all: true };
  if (orgRes.data && isRole(orgRes.data.role)) {
    role = orgRes.data.role;
  } else if (memberRes.data && isRole(memberRes.data.role)) {
    role = memberRes.data.role;
    if (!memberRes.data.all_locations) {
      const { data: locs, error: locError } = await supabase
        .from("practice_member_locations")
        .select("location_id")
        .eq("member_id", memberRes.data.id);
      if (locError) throw locError;
      locationAccess = { all: false, locationIds: (locs ?? []).map((l) => l.location_id) };
    }
  } else {
    return null;
  }

  return {
    user: { id: user.id, email: user.email },
    supabase,
    organisationId: chosen.organisationId,
    practiceId: chosen.id,
    role,
    locationAccess,
    practices,
  };
}

async function readActivePracticeCookie(): Promise<string | null> {
  try {
    return (await cookies()).get(ACTIVE_PRACTICE_COOKIE)?.value ?? null;
  } catch {
    return null; // outside a request (tests, scripts)
  }
}

/**
 * Resolve the signed-in user, their practice and their role for an API route or server component.
 *
 * Pass `permission` (one or several; all are required) to enforce what the caller may do. The
 * database enforces the same rules through RLS; this check gives a clear 403 instead of an empty
 * result and keeps privileged code (service-role calls) honest.
 */
export async function requirePracticeContext(options: { permission?: Permission | Permission[] } = {}): Promise<AuthContext> {
  const supabase = await createSupabaseServerClient();
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) throw unauthorized();

  const ctx = await loadPracticeContext(supabase, user, await readActivePracticeCookie());
  if (!ctx) throw forbidden("No practice is linked to this account. Complete onboarding first.");

  const required = options.permission === undefined ? [] : Array.isArray(options.permission) ? options.permission : [options.permission];
  for (const permission of required) {
    if (!can(ctx, permission)) throw forbidden("Your role cannot perform this action");
  }
  return ctx;
}

/**
 * For server components (layouts, pages): the signed-in user and their practice context, or null for
 * either. Never throws for "not signed in" / "no practice yet" so the caller can redirect.
 */
export async function getOptionalPracticeContext(): Promise<{ user: User | null; ctx: AuthContext | null }> {
  const supabase = await createSupabaseServerClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return { user: null, ctx: null };
  return { user, ctx: await loadPracticeContext(supabase, user, await readActivePracticeCookie()) };
}

/** For endpoints usable before a practice exists (onboarding). */
export async function requireUser() {
  const supabase = await createSupabaseServerClient();
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) throw unauthorized();
  return { user, supabase };
}
