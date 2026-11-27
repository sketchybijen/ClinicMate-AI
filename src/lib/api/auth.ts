import "server-only";
import type { SupabaseClient, User } from "@supabase/supabase-js";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { forbidden, unauthorized } from "./errors";

export type SalonRole = "owner" | "admin" | "staff";

export interface AuthContext {
  user: Pick<User, "id" | "email">;
  /** User-scoped client: all queries run under this user's RLS. */
  supabase: SupabaseClient;
  /** Derived from the user's membership, never taken from the request. */
  salonId: string;
  role: SalonRole;
}

/**
 * Resolve the signed-in user and their salon from the session cookie.
 *
 * The salon is looked up from salon_members for the authenticated user; clients never
 * supply a salon_id we would have to trust. MVP rule: a user belongs to one salon.
 */
export async function requireSalonContext(options: { roles?: SalonRole[] } = {}): Promise<AuthContext> {
  const supabase = await createSupabaseServerClient();
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) throw unauthorized();

  const { data: membership, error: memberError } = await supabase
    .from("salon_members")
    .select("salon_id, role")
    .eq("user_id", user.id)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (memberError) throw memberError;
  if (!membership) throw forbidden("No salon is linked to this account. Complete onboarding first.");

  const role = membership.role as SalonRole;
  if (options.roles && !options.roles.includes(role)) throw forbidden("Your role cannot perform this action");

  return { user: { id: user.id, email: user.email }, supabase, salonId: membership.salon_id, role };
}

/** For endpoints usable before a salon exists (onboarding). */
export async function requireUser() {
  const supabase = await createSupabaseServerClient();
  const { data: { user }, error } = await supabase.auth.getUser();
  if (error || !user) throw unauthorized();
  return { user, supabase };
}
