import { requirePracticeContext } from "@/lib/api/auth";
import { ApiError } from "@/lib/api/errors";
import { handle } from "@/lib/api/route";
import { ok, readJson } from "@/lib/api/response";
import { CsvError, detectMapping, looksLikeHeaderRow, mapRows, parseCsv, MAX_IMPORT_ROWS } from "@/lib/imports/csv";
import { csvBodySchema } from "@/lib/validation/imports";

export const dynamic = "force-dynamic";

/**
 * POST /api/imports/preview — what WOULD be imported (patients.import). Nothing is written.
 *
 * The person sees the detected columns, the first rows as the system reads them, and every row that
 * could not be read, before deciding to go ahead.
 */
export function POST(req: Request) {
  return handle(async () => {
    await requirePracticeContext({ permission: "patients.import" });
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
    if (dataRows.length === 0) throw new ApiError(422, "invalid_csv", "That file has headings but no patients");
    if (dataRows.length > MAX_IMPORT_ROWS) {
      throw new ApiError(422, "too_many_rows", `That file has ${dataRows.length} rows; import at most ${MAX_IMPORT_ROWS} at a time`);
    }

    const mapping = b.mapping ?? detectMapping(headers);
    const mapped = mapRows(dataRows, mapping, hasHeader ? 2 : 1);
    const problems = mapped.filter((r) => r.problems.length > 0);

    return ok({
      fileName: b.fileName,
      hasHeaderRow: hasHeader,
      headers,
      mapping,
      totalRows: mapped.length,
      importableRows: mapped.length - problems.length,
      sample: mapped.slice(0, 5),
      problems: problems.slice(0, 20).map((r) => ({ row: r.rowNumber, problems: r.problems })),
      problemCount: problems.length,
    });
  });
}
