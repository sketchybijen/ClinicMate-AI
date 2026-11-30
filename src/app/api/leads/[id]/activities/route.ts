import { requirePracticeContext } from "@/lib/api/auth";
import { notFound } from "@/lib/api/errors";
import { handle, uuidParam } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { activityCreateSchema } from "@/lib/validation/patients";

export const dynamic = "force-dynamic";

/** POST /api/leads/[id]/activities — add a note, call or message record to an enquiry (append-only). */
export function POST(req: Request, ctx: RouteContext<"/api/leads/[id]/activities">) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "patients.edit" });
    const leadId = uuidParam((await ctx.params).id);
    const body = activityCreateSchema.parse(await readJson(req));

    const lead = await supabase.from("leads").select("id").eq("id", leadId).eq("practice_id", practiceId).maybeSingle();
    if (lead.error) throw lead.error;
    if (!lead.data) throw notFound("Enquiry not found");

    const { data, error } = await supabase.from("lead_activities")
      .insert({ practice_id: practiceId, lead_id: leadId, kind: body.kind, body: body.body })
      .select("id").single();
    if (error) throw error;
    return ok({ activityId: (data as { id: string }).id }, 201);
  });
}
