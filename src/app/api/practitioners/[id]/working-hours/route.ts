import { requirePracticeContext } from "@/lib/api/auth";
import { notFound } from "@/lib/api/errors";
import { handle, uuidParam } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { workingHoursSchema, type WorkingHoursEntry } from "@/lib/validation/appointments";
import { invalid, rethrow } from "../../../patients/_shared";

export const dynamic = "force-dynamic";

type Row = { id: string; location_id: string; weekday: string; starts_at: string; ends_at: string };

/** Postgres returns a `time` as HH:MM:SS; the diary works in HH:MM. */
const hhmm = (t: string) => t.slice(0, 5);
const toEntry = (r: Row) => ({ locationId: r.location_id, weekday: r.weekday, startsAt: hhmm(r.starts_at), endsAt: hhmm(r.ends_at) });

/** GET /api/practitioners/[id]/working-hours — the weekly pattern (appointments.view). */
export function GET(_req: Request, ctx: RouteContext<"/api/practitioners/[id]/working-hours">) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "appointments.view" });
    const id = uuidParam((await ctx.params).id);
    const { data, error } = await supabase.from("practitioner_working_hours")
      .select("id, location_id, weekday, starts_at, ends_at")
      .eq("practice_id", practiceId).eq("practitioner_id", id)
      .order("weekday").order("starts_at").overrideTypes<Row[]>();
    if (error) throw error;
    return ok((data ?? []).map(toEntry));
  });
}

/**
 * PUT /api/practitioners/[id]/working-hours — replace the whole pattern (practice.manage).
 *
 * A replace rather than a diff: a weekly pattern is small, and the screen edits it as one thing.
 * Sending an empty list clears it.
 */
export function PUT(req: Request, ctx: RouteContext<"/api/practitioners/[id]/working-hours">) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "practice.manage" });
    const id = uuidParam((await ctx.params).id);
    const entries: WorkingHoursEntry[] = workingHoursSchema.parse(await readJson(req));

    // Confirm the practitioner is ours before writing: RLS would stop a cross-tenant write, but a
    // plain "not found" is a better answer than a silent no-op.
    const { data: practitioner, error: readError } = await supabase.from("practitioners")
      .select("id").eq("id", id).eq("practice_id", practiceId).maybeSingle();
    if (readError) throw readError;
    if (!practitioner) throw notFound("Practitioner not found");

    const { error: delError } = await supabase.from("practitioner_working_hours").delete()
      .eq("practice_id", practiceId).eq("practitioner_id", id);
    if (delError) throw delError;

    if (entries.length === 0) return ok([]);

    const { error: insError } = await supabase.from("practitioner_working_hours").insert(
      entries.map((e) => ({
        practice_id: practiceId, practitioner_id: id, location_id: e.locationId,
        weekday: e.weekday, starts_at: e.startsAt, ends_at: e.endsAt,
      })),
    );
    if (insError) {
      return rethrow(insError, {
        // The hours table hangs off practitioner_locations, so this is the only way to get a 23503.
        "23503": invalid("Add the location to this practitioner before setting hours there"),
        "23505": invalid("That shift is already in the pattern"),
      });
    }
    return ok(entries);
  });
}
