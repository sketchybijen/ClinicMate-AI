/**
 * A small CSV reader (RFC 4180) and the column mapping an import needs.
 *
 * Written here rather than pulled from a dependency because the whole job is: split on commas,
 * honour quotes, and cope with the three line endings and the byte-order mark that spreadsheets
 * produce. It never evaluates a cell, so a cell beginning with "=" is text, not a formula.
 */

export const MAX_IMPORT_ROWS = 20000;
export const MAX_CSV_BYTES = 5 * 1024 * 1024;

export class CsvError extends Error {}

/** Rows of raw cells. Blank lines are skipped; ragged rows are padded, never silently dropped. */
export function parseCsv(input: string): string[][] {
  const text = input.replace(/^﻿/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  let sawCell = false;

  const endCell = () => { row.push(cell); cell = ""; sawCell = false; };
  const endRow = () => {
    endCell();
    if (row.length > 1 || row[0] !== "") rows.push(row);
    row = [];
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i += 1; } else { inQuotes = false; }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"' && !sawCell) { inQuotes = true; sawCell = true; continue; }
    if (ch === ",") { endCell(); continue; }
    if (ch === "\r") { if (text[i + 1] === "\n") i += 1; endRow(); continue; }
    if (ch === "\n") { endRow(); continue; }
    cell += ch;
    sawCell = true;
  }
  if (inQuotes) throw new CsvError("The file has a quotation mark that is never closed");
  if (cell !== "" || row.length > 0) endRow();

  const width = Math.max(0, ...rows.map((r) => r.length));
  return rows.map((r) => (r.length === width ? r : [...r, ...Array(width - r.length).fill("")]).map((v) => v.trim()));
}

/** The patient fields an import can fill, and the headings people actually use for them. */
export const IMPORT_FIELDS = ["firstName", "lastName", "dateOfBirth", "mobile", "phone", "email", "externalId"] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];

export const FIELD_LABELS: Record<ImportField, string> = {
  firstName: "First name", lastName: "Last name", dateOfBirth: "Date of birth",
  mobile: "Mobile", phone: "Other phone", email: "Email", externalId: "Reference in your other system",
};

const ALIASES: Record<ImportField, string[]> = {
  firstName: ["first name", "firstname", "first", "given name", "givenname", "forename", "patient first name"],
  lastName: ["last name", "lastname", "last", "surname", "family name", "familyname", "patient last name"],
  dateOfBirth: ["date of birth", "dateofbirth", "dob", "birth date", "birthdate", "born"],
  mobile: ["mobile", "mobile number", "mobile phone", "cell", "cell phone", "mobile no", "mob"],
  phone: ["phone", "telephone", "home phone", "landline", "phone number", "contact number", "tel"],
  email: ["email", "e mail", "email address", "e mail address", "mail"],
  externalId: ["patient id", "patient number", "reference", "ref", "external id", "pms id", "record number", "chart number"],
};

const normaliseHeader = (h: string) => h.toLowerCase().replace(/[_\-.]+/g, " ").replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();

/** Which column holds which field. Unrecognised columns are simply left out: nothing is guessed from data. */
export function detectMapping(headers: string[]): Partial<Record<ImportField, number>> {
  const mapping: Partial<Record<ImportField, number>> = {};
  const used = new Set<number>();
  headers.forEach((raw, index) => {
    const h = normaliseHeader(raw);
    if (!h) return;
    for (const field of IMPORT_FIELDS) {
      if (mapping[field] !== undefined || used.has(index)) continue;
      if (ALIASES[field].includes(h)) { mapping[field] = index; used.add(index); break; }
    }
  });
  return mapping;
}

/** Does the first row look like headings rather than a patient? */
export function looksLikeHeaderRow(row: string[]): boolean {
  return Object.keys(detectMapping(row)).length > 0;
}

const MONTHS: Record<string, string> = {
  jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06",
  jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12",
};

/**
 * A date of birth as YYYY-MM-DD, or null when it cannot be read with confidence.
 * UK order is assumed for ambiguous numbers (05/06/1990 is 5 June), which is what UK practice
 * software exports; an unreadable or future date is left out rather than guessed.
 */
export function parseDateOfBirth(raw: string): string | null {
  const v = raw.trim();
  if (!v) return null;
  let y: number | undefined; let m: number | undefined; let d: number | undefined;

  const iso = v.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  const dmy = v.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  const named = v.match(/^(\d{1,2})[ -]([A-Za-z]{3,})[ -](\d{4})$/);
  if (iso) { y = +iso[1]; m = +iso[2]; d = +iso[3]; }
  else if (dmy) {
    d = +dmy[1]; m = +dmy[2]; y = +dmy[3];
    if (dmy[3].length === 2) y = y > 30 ? 1900 + y : 2000 + y;
  } else if (named) {
    d = +named[1]; m = Number(MONTHS[named[2].slice(0, 3).toLowerCase()]); y = +named[3];
  } else return null;

  if (!y || !m || !d || Number.isNaN(m) || m < 1 || m > 12 || d < 1 || d > 31 || y < 1900) return null;
  const iso8601 = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const parsed = new Date(`${iso8601}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.getUTCDate() !== d || parsed.getUTCMonth() + 1 !== m) return null;
  if (parsed.getTime() > Date.now()) return null;
  return iso8601;
}

export interface MappedRow {
  rowNumber: number;
  values: { firstName: string | null; lastName: string | null; dateOfBirth: string | null; mobile: string | null; phone: string | null; email: string | null; externalId: string | null };
  problems: string[];
}

const cell = (row: string[], index: number | undefined): string | null => {
  if (index === undefined) return null;
  const v = (row[index] ?? "").trim();
  return v === "" ? null : v;
};

/**
 * Turns parsed rows into patient records, with a reason for anything that cannot be imported.
 * A row needs a name or a way to contact the person; everything else is optional.
 */
export function mapRows(rows: string[][], mapping: Partial<Record<ImportField, number>>, startRowNumber = 1): MappedRow[] {
  return rows.map((row, i) => {
    const problems: string[] = [];
    const rawDob = cell(row, mapping.dateOfBirth);
    const dateOfBirth = rawDob ? parseDateOfBirth(rawDob) : null;
    if (rawDob && !dateOfBirth) problems.push("the date of birth could not be read");

    const email = cell(row, mapping.email);
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) problems.push("the email address is not valid");

    const values = {
      firstName: cell(row, mapping.firstName),
      lastName: cell(row, mapping.lastName),
      dateOfBirth,
      mobile: cell(row, mapping.mobile),
      phone: cell(row, mapping.phone),
      email: email && problems.includes("the email address is not valid") ? null : email,
      externalId: cell(row, mapping.externalId),
    };
    const hasName = Boolean(values.firstName || values.lastName);
    const hasContact = Boolean(values.mobile || values.phone || values.email || values.externalId);
    if (!hasName && !hasContact) problems.push("the row has no name and no contact details");

    return { rowNumber: startRowNumber + i, values, problems };
  });
}
