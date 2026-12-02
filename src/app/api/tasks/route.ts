import { requirePracticeContext } from "@/lib/api/auth";
import { handle, parseQuery } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { listTasks } from "@/lib/database/patients";
import { taskCreateSchema, taskListQuery } from "@/lib/validation/patients";
import { invalid, rethrow } from "../patients/_shared";

export const dynamic = "force-dynamic";

/** GET /api/tasks?status=&assignedTo=me|unassigned|<uuid>&patientId=&limit=&offset= — the staff work queue. */
export function GET(req: Request) {
  return handle(async () => {
    const { supabase, practiceId, user } = await requirePracticeContext({ permission: "patients.view" });
    const query = parseQuery(taskListQuery, req.url);
    return ok(await listTasks(supabase, practiceId, user.id, query));
  });
}

/** POST /api/tasks — create a follow-up task (automatic tasks are created by the server with a dedupe key). */
export function POST(req: Request) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "patients.edit" });
    const body = taskCreateSchema.parse(await readJson(req));

    const { data, error } = await supabase.from("follow_up_tasks")
      .insert({
        practice_id: practiceId, patient_id: body.patientId ?? null, lead_id: body.leadId ?? null,
        title: body.title, description: body.description ?? null, kind: body.kind, priority: body.priority,
        due_at: body.dueAt ?? null, assigned_to: body.assignedTo ?? null,
        assigned_practitioner_id: body.assignedPractitionerId ?? null,
      })
      .select("id").single();
    if (error) {
      return rethrow(error, {
        "23514": invalid("That person cannot be assigned: they have no access to this practice, or that practitioner is not active"),
        "23503": invalid("That patient or enquiry does not belong to this practice"),
      });
    }
    return ok({ taskId: (data as { id: string }).id }, 201);
  });
}
