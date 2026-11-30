import { requirePracticeContext } from "@/lib/api/auth";
import { handle, parseQuery } from "@/lib/api/route";
import { ok } from "@/lib/api/response";
import { listAudit } from "@/lib/database/patients";
import { auditQuery } from "@/lib/validation/patients";

export const dynamic = "force-dynamic";

/** GET /api/audit-logs?entityType=&entityId=&action=&limit=&offset= — who did what (field names and ids, never values). Needs audit.view. */
export function GET(req: Request) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "audit.view" });
    const query = parseQuery(auditQuery, req.url);
    return ok(await listAudit(supabase, practiceId, query));
  });
}
