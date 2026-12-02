import { requirePracticeContext } from "@/lib/api/auth";
import { handle } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { practitionerCreateSchema } from "@/lib/validation/appointments";
import { invalid, rethrow } from "../patients/_shared";

export const dynamic = "force-dynamic";

type Row = { id: string; user_id: string | null; display_name: string; kind: string; colour: string; is_active: boolean };
export const toPractitioner = (r: Row, locationIds: string[] = []) =>
  ({ id: r.id, userId: r.user_id, displayName: r.display_name, kind: r.kind, colour: r.colour, isActive: r.is_active, locationIds });

/** Where each practitioner works, keyed by practitioner id. */
export async function locationsByPractitioner(
  supabase: Awaited<ReturnType<typeof requirePracticeContext>>["supabase"],
  practiceId: string,
): Promise<Map<string, string[]>> {
  const { data, error } = await supabase.from("practitioner_locations").select("practitioner_id, location_id").eq("practice_id", practiceId);
  if (error) throw error;
  const map = new Map<string, string[]>();
  for (const row of (data ?? []) as { practitioner_id: string; location_id: string }[]) {
    const list = map.get(row.practitioner_id);
    if (list) list.push(row.location_id);
    else map.set(row.practitioner_id, [row.location_id]);
  }
  return map;
}

/**
 * Replace a practitioner's locations with exactly the set given.
 *
 * Delete-then-insert rather than a diff: the set is small, and RLS means a link the caller may not
 * write simply does not move, instead of half-applying a change.
 */
export async function setPractitionerLocations(
  supabase: Awaited<ReturnType<typeof requirePracticeContext>>["supabase"],
  practiceId: string,
  practitionerId: string,
  locationIds: string[],
): Promise<string[]> {
  const wanted = [...new Set(locationIds)];
  const { error: delError } = await supabase.from("practitioner_locations").delete()
    .eq("practice_id", practiceId).eq("practitioner_id", practitionerId);
  if (delError) throw delError;
  if (wanted.length === 0) return [];
  const { error: insError } = await supabase.from("practitioner_locations")
    .insert(wanted.map((location_id) => ({ practice_id: practiceId, practitioner_id: practitionerId, location_id })));
  if (insError) return rethrow(insError, { "23503": invalid("That location does not exist") });
  return wanted;
}

/** GET /api/practitioners — whose diaries the calendar shows (appointments.view). */
export function GET() {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "appointments.view" });
    const [{ data, error }, byPractitioner] = await Promise.all([
      supabase.from("practitioners").select("id, user_id, display_name, kind, colour, is_active")
        .eq("practice_id", practiceId).order("display_name").overrideTypes<Row[]>(),
      locationsByPractitioner(supabase, practiceId),
    ]);
    if (error) throw error;
    return ok((data ?? []).map((r) => toPractitioner(r, byPractitioner.get(r.id) ?? [])));
  });
}

/** POST /api/practitioners — add a diary (practice.manage: managers and owners). */
export function POST(req: Request) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "practice.manage" });
    const b = practitionerCreateSchema.parse(await readJson(req));
    const { data, error } = await supabase.from("practitioners")
      .insert({ practice_id: practiceId, display_name: b.displayName, kind: b.kind, colour: b.colour, user_id: b.userId })
      .select("id, user_id, display_name, kind, colour, is_active").single().overrideTypes<Row>();
    if (error) return rethrow(error, { "23503": invalid("That user does not exist") });
    const locationIds = await setPractitionerLocations(supabase, practiceId, data.id, b.locationIds);
    return ok(toPractitioner(data, locationIds), 201);
  });
}
