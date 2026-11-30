import { requirePracticeContext } from "@/lib/api/auth";
import { handle } from "@/lib/api/route";
import { ok } from "@/lib/api/response";
import { listReviews } from "@/lib/database/patients";

export const dynamic = "force-dynamic";

/** GET /api/patient-reviews — uncertain patient matches waiting for a person to decide. */
export function GET() {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "patients.view" });
    return ok(await listReviews(supabase, practiceId));
  });
}
