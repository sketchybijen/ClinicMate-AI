import { z } from "zod";
import { requirePracticeContext } from "@/lib/api/auth";
import { ApiError } from "@/lib/api/errors";
import { handle } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { INTEGRATION_PROVIDERS, PROVIDER_LABELS } from "@/lib/integrations/adapter";

export const dynamic = "force-dynamic";

type Row = {
  id: string; provider: string; status: string; settings: Record<string, unknown>;
  sync_patients: boolean; last_sync_at: string | null; last_sync_run_id: string | null; last_error: string | null;
};
export const toIntegrationDto = (r: Row) => ({
  id: r.id, provider: r.provider, providerLabel: PROVIDER_LABELS[r.provider as keyof typeof PROVIDER_LABELS] ?? r.provider,
  status: r.status, settings: r.settings ?? {}, syncPatients: r.sync_patients,
  lastSyncAt: r.last_sync_at, lastSyncRunId: r.last_sync_run_id, lastError: r.last_error,
});
const COLUMNS = "id, provider, status, settings, sync_patients, last_sync_at, last_sync_run_id, last_error";

const upsertSchema = z.object({
  provider: z.enum(INTEGRATION_PROVIDERS),
  settings: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).default({}),
  syncPatients: z.boolean().default(true),
}).strict();

/**
 * GET /api/integrations — the practice's connections to other systems (any member).
 * Credentials are not in the response: the column is not even granted to signed-in users.
 */
export function GET() {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext();
    const { data, error } = await supabase.from("integrations").select(COLUMNS)
      .eq("practice_id", practiceId).order("provider").overrideTypes<Row[]>();
    if (error) throw error;
    return ok((data ?? []).map(toIntegrationDto));
  });
}

/**
 * PUT /api/integrations — add or change a connection (integrations.manage).
 * Changing the settings disconnects it until it is tested again (a database trigger), and status,
 * credentials and sync times are server-owned whatever the request says.
 */
export function PUT(req: Request) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "integrations.manage" });
    const b = upsertSchema.parse(await readJson(req));

    const { data: existing, error: readError } = await supabase.from("integrations")
      .select("id").eq("practice_id", practiceId).eq("provider", b.provider).maybeSingle();
    if (readError) throw readError;

    const fields = { settings: b.settings, sync_patients: b.syncPatients };
    const { error } = existing
      ? await supabase.from("integrations").update(fields).eq("practice_id", practiceId).eq("provider", b.provider)
      : await supabase.from("integrations").insert({ practice_id: practiceId, provider: b.provider, ...fields });
    if (error) {
      if (error.code === "23514") throw new ApiError(422, "validation_error", "Those settings are not allowed");
      throw error;
    }

    const { data, error: afterError } = await supabase.from("integrations").select(COLUMNS)
      .eq("practice_id", practiceId).eq("provider", b.provider).single().overrideTypes<Row>();
    if (afterError) throw afterError;
    return ok(toIntegrationDto(data), existing ? 200 : 201);
  });
}
