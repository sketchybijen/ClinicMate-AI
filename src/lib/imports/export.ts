/**
 * Writing CSV for an export.
 *
 * Spreadsheets treat a cell starting with =, +, - or @ as a formula, which is how a CSV export
 * becomes an attack on whoever opens it. Every such cell is prefixed with an apostrophe so it is
 * read as text. Values are never otherwise altered.
 */
const needsQuoting = (v: string) => /[",\r\n]/.test(v);
const isFormula = (v: string) => /^[=+\-@\t\r]/.test(v);

export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  const raw = String(value);
  const safe = isFormula(raw) ? `'${raw}` : raw;
  return needsQuoting(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** Headers and rows to a CSV document (CRLF, as spreadsheets expect). */
export function toCsv(headers: (string | number | null)[][], rows: (string | number | null)[][]): string {
  return [...headers, ...rows].map((row) => row.map(csvCell).join(",")).join("\r\n");
}

export const PATIENT_EXPORT_HEADERS = [
  "patient_id", "first_name", "last_name", "date_of_birth", "status", "source",
  "opted_out", "mobile", "other_phone", "email", "created_at",
];

export interface PatientExportRow {
  id: string; first_name: string | null; last_name: string | null; date_of_birth: string | null;
  status: string; source: string; opted_out: boolean; created_at: string;
  mobile: string | null; phone: string | null; email: string | null;
}

export const patientExportRow = (p: PatientExportRow): (string | null)[] => [
  p.id, p.first_name, p.last_name, p.date_of_birth, p.status, p.source,
  p.opted_out ? "yes" : "no", p.mobile, p.phone, p.email, p.created_at,
];
