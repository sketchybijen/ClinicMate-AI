import { requirePracticeContext } from "@/lib/api/auth";
import { roleHasPermission } from "@/lib/auth/permissions";
import { ApiError } from "@/lib/api/errors";
import { handle } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { buildStoragePath, getStorageProvider, safeFileName, UPLOAD_URL_TTL_SECONDS } from "@/lib/storage/client";
import { isClinicalCategory, uploadUrlSchema } from "@/lib/validation/documents";
import { invalid, rethrow } from "../../patients/_shared";

export const dynamic = "force-dynamic";

/**
 * POST /api/documents/upload-url — step one of an upload (documents.upload; clinical categories also
 * need documents.clinical).
 *
 * The file does NOT pass through this server: the browser is given one signed URL, for one storage path,
 * for two minutes. The row is written first (status "pending") through the user's own session, so
 * row-level security decides whether this person may file this document against this patient at all.
 * An upload nobody completes is cleaned up by the daily purge.
 */
export function POST(req: Request) {
  return handle(async () => {
    const { supabase, practiceId, role } = await requirePracticeContext({ permission: "documents.upload" });
    const b = uploadUrlSchema.parse(await readJson(req));
    if (isClinicalCategory(b.category) && !roleHasPermission(role, "documents.clinical")) {
      throw new ApiError(403, "forbidden", "Only clinicians can file clinical documents");
    }

    const fileName = safeFileName(b.fileName);
    const storagePath = buildStoragePath({ practiceId, patientId: b.patientId, mimeType: b.mimeType });

    const { data, error } = await supabase.from("documents").insert({
      practice_id: practiceId, patient_id: b.patientId, category: b.category, title: b.title,
      file_name: fileName, mime_type: b.mimeType, storage_path: storagePath, status: "pending", source: "upload",
    }).select("id").single();
    if (error) {
      return rethrow(error, {
        "23503": invalid("That patient does not belong to this practice"),
        "42501": new ApiError(403, "forbidden", "You cannot file this kind of document"),
      });
    }

    const documentId = (data as { id: string }).id;
    const upload = await getStorageProvider(createSupabaseAdminClient()).createUploadUrl(storagePath);
    return ok({ documentId, uploadUrl: upload.url, token: upload.token, expiresInSeconds: UPLOAD_URL_TTL_SECONDS }, 201);
  });
}
