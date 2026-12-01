import { describe, expect, it } from "vitest";
import { CsvError, detectMapping, looksLikeHeaderRow, mapRows, parseCsv, parseDateOfBirth } from "@/lib/imports/csv";
import { toCsv, patientExportRow, PATIENT_EXPORT_HEADERS } from "@/lib/imports/export";

describe("reading a CSV file", () => {
  it("handles quotes, commas and newlines inside cells", () => {
    expect(parseCsv('a,b\n"Smith, Jane","line1\nline2"')).toEqual([["a", "b"], ["Smith, Jane", "line1\nline2"]]);
    expect(parseCsv('x\n"He said ""hi"""')).toEqual([["x"], ['He said "hi"']]);
  });

  it("copes with the byte-order mark and all three line endings", () => {
    expect(parseCsv("﻿a,b\r\n1,2\r3,4\n5,6")).toEqual([["a", "b"], ["1", "2"], ["3", "4"], ["5", "6"]]);
  });

  it("skips blank lines, pads ragged rows and trims spacing", () => {
    expect(parseCsv("a,b,c\n\n 1 , 2 \n")).toEqual([["a", "b", "c"], ["1", "2", ""]]);
  });

  it("never treats a cell as a formula", () => {
    expect(parseCsv("name\n=1+1")).toEqual([["name"], ["=1+1"]]);
  });

  it("refuses a file with an unclosed quotation mark instead of guessing", () => {
    expect(() => parseCsv('a,b\n"never ends')).toThrow(CsvError);
  });

  it("returns nothing for an empty file", () => {
    expect(parseCsv("")).toEqual([]);
    expect(parseCsv("\n\n")).toEqual([]);
  });
});

describe("matching columns to fields", () => {
  it("recognises the headings practice software actually exports", () => {
    expect(detectMapping(["First Name", "Surname", "DOB", "Mobile No", "Email Address", "Patient ID"]))
      .toEqual({ firstName: 0, lastName: 1, dateOfBirth: 2, mobile: 3, email: 4, externalId: 5 });
    expect(detectMapping(["given_name", "family-name", "Date Of Birth", "Telephone"]))
      .toEqual({ firstName: 0, lastName: 1, dateOfBirth: 2, phone: 3 });
  });

  it("leaves columns it does not recognise alone and never uses one column twice", () => {
    const mapping = detectMapping(["Notes", "Balance", "Email", "email address"]);
    expect(mapping).toEqual({ email: 2 });
  });

  it("can tell a heading row from a patient row", () => {
    expect(looksLikeHeaderRow(["First Name", "Surname"])).toBe(true);
    expect(looksLikeHeaderRow(["Jane", "Smith", "01/02/1990"])).toBe(false);
  });
});

describe("dates of birth", () => {
  it("reads ISO, UK and written dates", () => {
    expect(parseDateOfBirth("1990-06-05")).toBe("1990-06-05");
    expect(parseDateOfBirth("05/06/1990")).toBe("1990-06-05");       // UK order: 5 June
    expect(parseDateOfBirth("5.6.1990")).toBe("1990-06-05");
    expect(parseDateOfBirth("5 June 1990")).toBe("1990-06-05");
    expect(parseDateOfBirth("05-Jun-1990")).toBe("1990-06-05");
    expect(parseDateOfBirth("05/06/90")).toBe("1990-06-05");
    expect(parseDateOfBirth("05/06/15")).toBe("2015-06-05");
  });

  it("refuses anything it cannot read with confidence", () => {
    for (const bad of ["", "   ", "not a date", "32/01/1990", "05/13/1990", "1800-01-01", "2099-01-01", "1990"]) {
      expect(parseDateOfBirth(bad)).toBeNull();
    }
  });
});

describe("turning rows into patients", () => {
  const mapping = { firstName: 0, lastName: 1, dateOfBirth: 2, mobile: 3, email: 4 };

  it("maps values and numbers the rows as the person sees them in the file", () => {
    const rows = mapRows([["Jane", "Synthetic", "05/06/1990", "07700 900123", "jane@example.com"]], mapping, 2);
    expect(rows[0]).toMatchObject({
      rowNumber: 2,
      values: { firstName: "Jane", lastName: "Synthetic", dateOfBirth: "1990-06-05", mobile: "07700 900123", email: "jane@example.com", phone: null, externalId: null },
      problems: [],
    });
  });

  it("explains what is wrong instead of importing something half-read", () => {
    const rows = mapRows([
      ["Jane", "Synthetic", "not a date", "07700 900123", ""],
      ["", "", "", "", "nonsense-email"],
      ["", "", "", "", ""],
    ], mapping, 1);
    expect(rows[0].problems).toEqual(["the date of birth could not be read"]);
    expect(rows[0].values.dateOfBirth).toBeNull();
    expect(rows[1].problems).toContain("the email address is not valid");
    expect(rows[1].values.email).toBeNull();
    expect(rows[2].problems).toContain("the row has no name and no contact details");
  });

  it("accepts a row with only a contact detail or only a reference", () => {
    expect(mapRows([["", "", "", "07700 900123", ""]], mapping)[0].problems).toEqual([]);
    expect(mapRows([["", "", "", "", ""]], { externalId: 0 })[0].problems).toContain("the row has no name and no contact details");
    expect(mapRows([["PT-1"]], { externalId: 0 })[0].problems).toEqual([]);
  });
});

describe("writing a CSV file", () => {
  it("quotes anything containing a comma, quote or newline", () => {
    expect(toCsv([["a", "b"]], [["Smith, Jane", 'He said "hi"']])).toBe('a,b\r\n"Smith, Jane","He said ""hi"""');
    expect(toCsv([["x"]], [["line1\nline2"]])).toBe('x\r\n"line1\nline2"');
  });

  it("defuses cells a spreadsheet would treat as a formula", () => {
    expect(toCsv([["name"]], [["=1+1"]])).toBe("name\r\n'=1+1");
    expect(toCsv([["name"]], [["+44 7700 900123"]])).toBe("name\r\n'+44 7700 900123");
    expect(toCsv([["name"]], [["@someone"]])).toBe("name\r\n'@someone");
    expect(toCsv([["name"]], [["Jane"]])).toBe("name\r\nJane");
  });

  it("writes empty cells for missing values, never the word null", () => {
    const row = patientExportRow({
      id: "p1", first_name: "Jane", last_name: null, date_of_birth: null, status: "active", source: "manual",
      opted_out: false, created_at: "2026-12-01T10:00:00Z", mobile: null, phone: null, email: null,
    });
    const line = toCsv([PATIENT_EXPORT_HEADERS], [row]).split(String.fromCharCode(13, 10))[1];
    expect(line).toBe("p1,Jane,,,active,manual,no,,,,2026-12-01T10:00:00Z");
  });
});
