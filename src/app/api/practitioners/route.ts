import { requirePracticeContext } from "@/lib/api/auth";
import { handle } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { practitionerCreateSchema } from "@/lib/validation/appointments";
import { invalid, rethrow } from "../patients/_shared";

export const dynamic = "force-dynamic";

type Row = { id: string; user_id: string | null; display_name: string; kind: string; colour: string; is_active: boolean };
export const toPractitioner = (r: Row) => ({ id: r.id, userId: r.user_id, displayName: r.display_name, kind: r.kind, colour: r.colour, isActive: r.is_active });

/** GET /api/practitioners — whose diaries the calendar shows (appointments.view). */
export function GET() {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "appointments.view" });
    const { data, error } = await supabase.from("practitioners").select("id, user_id, display_name, kind, colour, is_active")
      .eq("practice_id", practiceId).order("display_name").overrideTypes<Row[]>();
    if (error) throw error;
    return ok((data ?? []).map(toPractitioner));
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
    return ok(toPractitioner(data), 201);
  });
}
