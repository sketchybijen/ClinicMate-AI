import { requirePracticeContext } from "@/lib/api/auth";
import { ApiError } from "@/lib/api/errors";
import { handle, parseQuery } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getImportRun, listImportRuns } from "@/lib/database/imports";
import { CsvError, detectMapping, looksLikeHeaderRow, mapRows, parseCsv, MAX_IMPORT_ROWS } from "@/lib/imports/csv";
import { csvBodySchema, importListQuery } from "@/lib/validation/imports";
import { runPendingJobs } from "@/lib/jobs/run";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** GET /api/imports — recent imports and how they went (patients.import). */
export function GET(req: Request) {
  return handle(async () => {
    const { supabase, practiceId } = await requirePracticeContext({ permission: "patients.import" });
    const { limit } = parseQuery(importListQuery, req.url);
    return ok(await listImportRuns(supabase, practiceId, limit));
  });
}

/**
 * POST /api/imports — stage a CSV and start importing it (patients.import).
 *
 * Rows that cannot be read are left out here, with their row numbers reported, rather than being
 * half-imported. The rest are staged and worked through by a background job in batches, so a large
 * file does not depend on one request finishing. Imported details are never consent to contact anyone.
 */
export function POST(req: Request) {
  return handle(async () => {
    const { supabase, practiceId, user } = await requirePracticeContext({ permission: "patients.import" });
    const b = csvBodySchema.parse(await readJson(req));

    let rows: string[][];
    try {
      rows = parseCsv(b.csv);
    } catch (err) {
      throw new ApiError(422, "invalid_csv", err instanceof CsvError ? err.message : "That file could not be read as CSV");
    }
    if (rows.length === 0) throw new ApiError(422, "invalid_csv", "That file has no rows");

    const hasHeader = b.hasHeaderRow ?? looksLikeHeaderRow(rows[0]);
    const headers = hasHeader ? rows[0] : rows[0].map((_, i) => `Column ${i + 1}`);
    const dataRows = hasHeader ? rows.slice(1) : rows;
    if (dataRows.length > MAX_IMPORT_ROWS) {
      throw new ApiError(422, "too_many_rows", `That file has ${dataRows.length} rows; import at most ${MAX_IMPORT_ROWS} at a time`);
    }

    const mapping = b.mapping ?? detectMapping(headers);
    if (Object.keys(mapping).length === 0) {
      throw new ApiError(422, "no_columns_mapped", "None of the columns could be matched to patient details. Choose them yourself and try again.");
    }

    const mapped = mapRows(dataRows, mapping, hasHeader ? 2 : 1);
    const usable = mapped.filter((r) => r.problems.length === 0);
    const skipped = mapped.filter((r) => r.problems.length > 0).map((r) => ({ row: r.rowNumber, problems: r.problems }));
    if (usable.length === 0) throw new ApiError(422, "nothing_to_import", "None of the rows could be imported. Check the columns and the file.");

    // Staging and the job are written with the service-role client: the permission was checked above,
    // and the practice comes from the session, never from the request.
    const admin = createSupabaseAdminClient();
    const { data, error } = await admin.rpc("start_import_run", {
      p_practice_id: practiceId,
      p_file_name: b.fileName,
      p_mapping: mapping,
      p_rows: usable.map((r) => r.values),
      p_started_by: user.id,
      p_kind: "patients",
    });
    if (error) {
      if (error.code === "22023") throw new ApiError(422, "invalid_csv", error.message);
      throw error;
    }

    const runId = data as string;
    await runPendingJobs({ limit: 1 });      // make a start now; the job queue finishes the rest
    return ok({ run: await getImportRun(supabase, practiceId, runId), staged: usable.length, skipped }, 201);
  });
}
