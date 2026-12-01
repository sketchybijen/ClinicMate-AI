import { z } from "zod";
import { IMPORT_FIELDS, MAX_CSV_BYTES, MAX_IMPORT_ROWS } from "@/lib/imports/csv";

/** A column number for each field the person has mapped. Unmapped fields are simply absent. */
export const mappingSchema = z.object(
  Object.fromEntries(IMPORT_FIELDS.map((f) => [f, z.number().int().min(0).max(500).optional()])) as Record<
    (typeof IMPORT_FIELDS)[number], z.ZodOptional<z.ZodNumber>
  >,
).strict();

export const csvBodySchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  csv: z.string().min(1).max(MAX_CSV_BYTES),
  /** Leave out to use the columns detected from the heading row. */
  mapping: mappingSchema.optional(),
  hasHeaderRow: z.boolean().optional(),
}).strict();

export const importListQuery = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const patientExportQuery = z.object({
  status: z.enum(["active", "enquiry", "inactive", "archived", "all"]).default("all"),
  limit: z.coerce.number().int().min(1).max(MAX_IMPORT_ROWS).default(5000),
});
