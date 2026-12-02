import { requirePracticeContext } from "@/lib/api/auth";
import { ApiError, notFound } from "@/lib/api/errors";
import { handle, uuidParam } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { practitionerUpdateSchema } from "@/lib/validation/appointments";
import { invalid, rethrow } from "../../patients/_shared";
import { locationsByPractitioner, setPractitionerLocations, toPractitioner } from "../route";

export const dynamic = "force-dynamic";

/** PATCH /api/practitioners/[id] — rename, recolour or deactivate (practice.manage). Practitioners are never deleted. */
export function PATCH(req: Request, ctx: RouteContext<"/api/practitioners/[id]">) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "practice.manage" });
    const id = uuidParam((await ctx.params).id);
    const b = practitionerUpdateSchema.parse(await readJson(req));
    const update = {
      ...(b.displayName !== undefined && { display_name: b.displayName }),
      ...(b.kind !== undefined && { kind: b.kind }),
      ...(b.colour !== undefined && { colour: b.colour }),
      ...(b.userId !== undefined && { user_id: b.userId }),
      ...(b.isActive !== undefined && { is_active: b.isActive }),
    };
    if (Object.keys(update).length === 0 && b.locationIds === undefined) throw new ApiError(422, "validation_error", "Nothing to change");

    let row;
    if (Object.keys(update).length > 0) {
      const { data, error } = await supabase.from("practitioners").update(update).eq("id", id).eq("practice_id", practiceId)
        .select("id, user_id, display_name, kind, colour, is_active").maybeSingle();
      if (error) return rethrow(error, { "23503": invalid("That user does not exist") });
      row = data;
    } else {
      // Only the locations are changing; read the practitioner so the response still describes it.
      const { data, error } = await supabase.from("practitioners").select("id, user_id, display_name, kind, colour, is_active")
        .eq("id", id).eq("practice_id", practiceId).maybeSingle();
      if (error) throw error;
      row = data;
    }
    if (!row) throw notFound("Practitioner not found");

    const locationIds = b.locationIds !== undefined
      ? await setPractitionerLocations(supabase, practiceId, id, b.locationIds)
      : (await locationsByPractitioner(supabase, practiceId)).get(id) ?? [];
    return ok(toPractitioner(row as Parameters<typeof toPractitioner>[0], locationIds));
  });
}
