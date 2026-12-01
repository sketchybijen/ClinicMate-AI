import { ok, toErrorResponse } from "@/lib/api/response";
import { requireCronSecret } from "@/lib/api/cron";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createStorageCleanupStore } from "@/lib/database/documents";
import { getStorageProvider } from "@/lib/storage/client";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * GET /api/cron/purge — the daily sweep:
 *   1. data retention (purge_expired_data in the database)
 *   2. upload links nobody used (their rows go, which queues their files)
 *   3. files queued for removal, because a document was deleted or a patient erased
 * A file that cannot be removed is retried on later runs and given up on after five attempts,
 * so one bad path never blocks the rest.
 */
export async function GET(req: Request) {
  try {
    requireCronSecret(req);
    const db = createSupabaseAdminClient();
    const { data, error } = await db.rpc("purge_expired_data");
    if (error) throw error;

    const cleanup = createStorageCleanupStore(db);
    const abandoned = await cleanup.abandonStaleUploads();
    const pending = await cleanup.pending(100);

    let removed = 0; let failed = 0;
    if (pending.length > 0) {
      const storage = getStorageProvider(db);
      for (const row of pending) {
        try {
          await storage.remove([row.storage_path]);
          await cleanup.done([row.id]);
          removed += 1;
        } catch (err) {
          await cleanup.failed([row.id], err instanceof Error ? err.message : "unknown error");
          failed += 1;
        }
      }
    }
    return ok({ ...(data as Record<string, unknown>), storage: { abandonedUploads: abandoned, filesRemoved: removed, filesFailed: failed } });
  } catch (err) {
    return toErrorResponse(err);
  }
}
