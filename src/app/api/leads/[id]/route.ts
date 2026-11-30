import { requirePracticeContext } from "@/lib/api/auth";
import { notFound } from "@/lib/api/errors";
import { handle, uuidParam } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { leadUpdateSchema } from "@/lib/validation/patients";
import { invalid, rethrow } from "../../patients/_shared";

export const dynamic = "force-dynamic";

/** PATCH /api/leads/[id] — change status, interest, assignee or location. The database stamps closed_at. */
export function PATCH(req: Request, ctx: RouteContext<"/api/leads/[id]">) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "patients.edit" });
    const id = uuidParam((await ctx.params).id);
    const body = leadUpdateSchema.parse(await readJson(req));

    const update = {
      ...(body.status !== undefined && { status: body.status }),
      ...(body.interest !== undefined && { interest: body.interest }),
      ...(body.assignedTo !== undefined && { assigned_to: body.assignedTo }),
      ...(body.locationId !== undefined && { location_id: body.locationId }),
    };
    const { data, error } = await supabase.from("leads").update(update).eq("id", id).eq("practice_id", practiceId).select("id").maybeSingle();
    if (error) {
      return rethrow(error, {
        "23514": invalid("That person cannot be assigned: they have no access to this practice"),
        "23503": invalid("That location does not belong to this practice"),
      });
    }
    if (!data) throw notFound("Enquiry not found");
    return ok({ leadId: id, updated: true });
  });
}
