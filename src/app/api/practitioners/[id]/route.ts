import { requirePracticeContext } from "@/lib/api/auth";
import { ApiError, notFound } from "@/lib/api/errors";
import { handle, uuidParam } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { practitionerUpdateSchema } from "@/lib/validation/appointments";
import { invalid, rethrow } from "../../patients/_shared";
import { toPractitioner } from "../route";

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
    if (Object.keys(update).length === 0) throw new ApiError(422, "validation_error", "Nothing to change");
    const { data, error } = await supabase.from("practitioners").update(update).eq("id", id).eq("practice_id", practiceId)
      .select("id, user_id, display_name, kind, colour, is_active").maybeSingle();
    if (error) return rethrow(error, { "23503": invalid("That user does not exist") });
    if (!data) throw notFound("Practitioner not found");
    return ok(toPractitioner(data as Parameters<typeof toPractitioner>[0]));
  });
}
