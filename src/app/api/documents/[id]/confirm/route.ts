import { requirePracticeContext } from "@/lib/api/auth";
import { ApiError, notFound } from "@/lib/api/errors";
import { handle, uuidParam } from "@/lib/api/route";
import { ok } from "@/lib/api/response";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getDocument } from "@/lib/database/documents";
import { getStorageProvider, MAX_DOCUMENT_BYTES } from "@/lib/storage/client";

export const dynamic = "force-dynamic";

/**
 * POST /api/documents/[id]/confirm — step two of an upload (documents.upload).
 *
 * The server asks storage what is really there before the document becomes visible, so a row can
 * never claim a file that was never uploaded, and the recorded size is the stored size, not the
 * browser's word for it.
 */
export function POST(_req: Request, ctx: RouteContext<"/api/documents/[id]/confirm">) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "documents.upload" });
    const id = uuidParam((await ctx.params).id);

    const { data: row, error } = await supabase.from("documents")
      .select("id, storage_path, status").eq("practice_id", practiceId).eq("id", id).maybeSingle()
      .overrideTypes<{ id: string; storage_path: string; status: string }>();
    if (error) throw error;
    if (!row) throw notFound("Document not found");
    if (row.status === "ready") return ok(await getDocument(supabase, practiceId, id));

    const stored = await getStorageProvider(createSupabaseAdminClient()).statObject(row.storage_path);
    if (!stored || stored.size <= 0) throw new ApiError(422, "upload_incomplete", "The file did not arrive. Try uploading it again.");
    if (stored.size > MAX_DOCUMENT_BYTES) throw new ApiError(422, "file_too_large", "That file is larger than 25 MB.");

    const { error: updateError } = await supabase.from("documents")
      .update({ status: "ready", size_bytes: stored.size }).eq("practice_id", practiceId).eq("id", id);
    if (updateError) throw updateError;
    return ok(await getDocument(supabase, practiceId, id));
  });
}
