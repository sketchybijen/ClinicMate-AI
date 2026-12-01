import { requirePracticeContext } from "@/lib/api/auth";
import { notFound } from "@/lib/api/errors";
import { handle, uuidParam } from "@/lib/api/route";
import { ok } from "@/lib/api/response";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { DOWNLOAD_URL_TTL_SECONDS, getStorageProvider } from "@/lib/storage/client";

export const dynamic = "force-dynamic";

/**
 * GET /api/documents/[id]/download — a link to the file, good for one minute (documents.view, and
 * documents.clinical for clinical documents).
 *
 * log_document_access() refuses unless this person may see this document, and records who opened it
 * before any link is made, so every download leaves an audit entry.
 */
export function GET(_req: Request, ctx: RouteContext<"/api/documents/[id]/download">) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "documents.view" });
    const id = uuidParam((await ctx.params).id);

    const { data: row, error } = await supabase.from("documents")
      .select("id, storage_path, file_name, mime_type, status").eq("practice_id", practiceId).eq("id", id).maybeSingle()
      .overrideTypes<{ id: string; storage_path: string; file_name: string; mime_type: string; status: string }>();
    if (error) throw error;
    if (!row || row.status !== "ready") throw notFound("Document not found");

    const { error: logError } = await supabase.rpc("log_document_access", { p_document_id: id });
    if (logError) throw notFound("Document not found");

    const { url } = await getStorageProvider(createSupabaseAdminClient()).createDownloadUrl(row.storage_path, row.file_name);
    return ok({ url, fileName: row.file_name, mimeType: row.mime_type, expiresInSeconds: DOWNLOAD_URL_TTL_SECONDS });
  });
}
