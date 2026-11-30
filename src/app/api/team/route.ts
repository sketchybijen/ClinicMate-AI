import { requirePracticeContext } from "@/lib/api/auth";
import { handle } from "@/lib/api/route";
import { ok } from "@/lib/api/response";
import { listTeam } from "@/lib/database/patients";

export const dynamic = "force-dynamic";

/** GET /api/team — the people who can work in this practice (for assignee pickers). */
export function GET() {
  return handle(async () => {
    const { supabase, practiceId, organisationId } = await requirePracticeContext({ permission: "patients.view" });
    return ok(await listTeam(supabase, practiceId, organisationId));
  });
}
