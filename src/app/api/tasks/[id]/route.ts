import { requirePracticeContext } from "@/lib/api/auth";
import { notFound } from "@/lib/api/errors";
import { handle, uuidParam } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { taskUpdateSchema } from "@/lib/validation/patients";
import { invalid, rethrow } from "../../patients/_shared";

export const dynamic = "force-dynamic";

/** PATCH /api/tasks/[id] — edit, reassign, complete (`status: "done"`) or cancel a task. Completion is stamped by the database. */
export function PATCH(req: Request, ctx: RouteContext<"/api/tasks/[id]">) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "patients.edit" });
    const id = uuidParam((await ctx.params).id);
    const body = taskUpdateSchema.parse(await readJson(req));

    const update = {
      ...(body.title !== undefined && { title: body.title }),
      ...(body.description !== undefined && { description: body.description }),
      ...(body.priority !== undefined && { priority: body.priority }),
      ...(body.status !== undefined && { status: body.status }),
      ...(body.dueAt !== undefined && { due_at: body.dueAt }),
      ...(body.assignedTo !== undefined && { assigned_to: body.assignedTo }),
      ...(body.assignedPractitionerId !== undefined && { assigned_practitioner_id: body.assignedPractitionerId }),
    };
    const { data, error } = await supabase.from("follow_up_tasks").update(update).eq("id", id).eq("practice_id", practiceId).select("id").maybeSingle();
    if (error) return rethrow(error, { "23514": invalid("That person cannot be assigned: they have no access to this practice, or that practitioner is not active") });
    if (!data) throw notFound("Task not found");
    return ok({ taskId: id, updated: true });
  });
}
