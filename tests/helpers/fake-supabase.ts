/**
 * A table-aware fake of the user-scoped Supabase client, for testing route handlers and the
 * practice-context resolver without a database. It returns what RLS would return for the scenario
 * (the practices the user can reach, their memberships) and ignores the filters, which is exactly
 * why isolation itself is tested against real SQL in tests/db/*.
 */
export interface FakeScenario {
  user: { id: string; email: string } | null;
  /** What `select ... from practices` returns under the user's RLS. */
  practices?: { id: string; organisation_id: string; name: string; created_at?: string }[];
  /** Row from organisation_members for (organisation, user), if the user owns the organisation. */
  organisationRole?: string | null;
  /** Row from practice_members for (practice, user). */
  member?: { id: string; role: string; all_locations: boolean } | null;
  memberLocations?: string[];
}

export function fakeSupabase(get: () => FakeScenario, rpc: (...a: unknown[]) => unknown = () => ({ data: null, error: null })) {
  const builder = (table: string) => {
    const s = get();
    const rows = (): unknown[] => {
      if (table === "practices") return s.practices ?? [];
      if (table === "practice_member_locations") return (s.memberLocations ?? []).map((location_id) => ({ location_id }));
      return [];
    };
    const single = (): unknown => {
      if (table === "organisation_members") return s.organisationRole ? { role: s.organisationRole } : null;
      if (table === "practice_members") return s.member ?? null;
      return null;
    };
    const q: Record<string, unknown> = {};
    for (const m of ["select", "eq", "order", "limit", "update", "insert", "in"]) q[m] = () => q;
    q.maybeSingle = async () => ({ data: single(), error: null });
    q.single = async () => ({ data: single(), error: null });
    q.then = (resolve: (v: unknown) => unknown) => resolve({ data: rows(), error: null });
    return q;
  };
  return {
    auth: { getUser: async () => ({ data: { user: get().user }, error: get().user ? null : { message: "no session" } }) },
    rpc,
    from: builder,
  };
}
