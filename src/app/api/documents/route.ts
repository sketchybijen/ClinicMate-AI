import { requirePracticeContext } from "@/lib/api/auth";
import { handle, parseQuery } from "@/lib/api/route";
import { ok } from "@/lib/api/response";
import { listDocuments } from "@/lib/database/documents";
import { documentListQuery } from "@/lib/validation/documents";

export const dynamic = "force-dynamic";

/**
 * GET /api/documents?patientId=&category=&scope=patient|practice|all — documents this person may see.
 * Clinical documents are hidden by row-level security from anyone without documents.clinical, so the
 * list is filtered by the database rather than by this route.
 */
export function GET(req: Request) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "documents.view" });
    return ok(await listDocuments(supabase, practiceId, parseQuery(documentListQuery, req.url)));
  });
}
