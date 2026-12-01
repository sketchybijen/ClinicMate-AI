import { requirePracticeContext } from "@/lib/api/auth";
import { notFound } from "@/lib/api/errors";
import { handle, uuidParam } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { requestUpdateSchema } from "@/lib/validation/appointments";

export const dynamic = "force-dynamic";

/**
 * PATCH /api/appointment-requests/[id] {status: CONTACTED | DECLINED | CANCELLED} (appointments.manage).
 * CONFIRMED is set only by booking an appointment from the request (POST /api/appointments with requestId).
 */
export function PATCH(req: Request, ctx: RouteContext<"/api/appointment-requests/[id]">) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "appointments.manage" });
    const id = uuidParam((await ctx.params).id);
    const { status } = requestUpdateSchema.parse(await readJson(req));
    const { data, error } = await supabase.from("appointment_requests").update({ status }).eq("id", id).eq("practice_id", practiceId).select("id").maybeSingle();
    if (error) throw error;
    if (!data) throw notFound("Request not found");
    return ok({ id, status });
  });
}
