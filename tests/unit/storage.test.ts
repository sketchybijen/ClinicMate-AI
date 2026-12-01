import { describe, expect, it } from "vitest";
import {
  ALLOWED_MIME_TYPES, buildStoragePath, extensionFor, isAllowedMimeType, isMockStorageUrl,
  mockStorageProvider, safeFileName, storageMode, MAX_DOCUMENT_BYTES,
} from "@/lib/storage/client";
import { CLINICAL_CATEGORIES, DOCUMENT_CATEGORIES, CATEGORY_LABELS, isClinicalCategory } from "@/lib/validation/documents";
import { readFileSync } from "node:fs";
import { join } from "node:path";

describe("what may be uploaded", () => {
  it("accepts documents and images, refuses executables, archives and office macros", () => {
    for (const mime of ["application/pdf", "image/jpeg", "image/png", "image/webp", "image/tiff", "image/heic", "text/plain"]) {
      expect(isAllowedMimeType(mime)).toBe(true);
    }
    for (const mime of ["application/x-msdownload", "application/zip", "application/vnd.ms-excel.sheet.macroEnabled.12", "text/html", "image/svg+xml", ""]) {
      expect(isAllowedMimeType(mime)).toBe(false);
    }
    expect(Object.hasOwn(ALLOWED_MIME_TYPES, "constructor")).toBe(false);   // prototype keys are not types
    expect(MAX_DOCUMENT_BYTES).toBe(26214400);
  });

  it("gives every accepted type a sensible extension", () => {
    expect(extensionFor("application/pdf")).toBe("pdf");
    expect(extensionFor("image/jpeg")).toBe("jpg");
    expect(extensionFor("application/unknown")).toBe("bin");
  });
});

describe("storage paths and file names", () => {
  it("puts a file under its practice, never reveals who it belongs to, and is unique each time", () => {
    const practiceId = "11111111-1111-4111-8111-111111111111";
    const patientId = "22222222-2222-4222-8222-222222222222";
    const a = buildStoragePath({ practiceId, patientId, mimeType: "application/pdf" });
    const b = buildStoragePath({ practiceId, patientId, mimeType: "application/pdf" });
    expect(a.startsWith(`${practiceId}/${patientId}/`)).toBe(true);
    expect(a.endsWith(".pdf")).toBe(true);
    expect(a).not.toBe(b);
    expect(buildStoragePath({ practiceId, patientId: null, mimeType: "image/png" })).toMatch(new RegExp(`^${practiceId}/practice/[0-9a-f-]+\\.png$`));
  });

  it("strips directories, traversal and control characters out of a file name", () => {
    expect(safeFileName("../../etc/passwd")).toBe("passwd");
    expect(safeFileName("C:\\Users\\bws\\x-ray.jpg")).toBe("x-ray.jpg");
    expect(safeFileName("note..\\..\\secret.pdf")).toBe("secret.pdf");
    expect(safeFileName("bad\u0000name\u001f.pdf")).toBe("badname.pdf");
    expect(safeFileName('quote"and\'.pdf')).toBe("quoteand.pdf");
    expect(safeFileName("   ")).toBe("file");
    expect(safeFileName("x".repeat(400)).length).toBe(255);
  });
});

describe("the mock provider", () => {
  it("is the default, stores nothing real and hands back obviously fake links", async () => {
    expect(storageMode()).toBe("mock");
    const path = "p/pat/one.pdf";
    const up = await mockStorageProvider.createUploadUrl(path);
    expect(isMockStorageUrl(up.url)).toBe(true);
    expect(up.url).not.toContain("supabase");
    const down = await mockStorageProvider.createDownloadUrl(path, "report.pdf");
    expect(isMockStorageUrl(down.url)).toBe(true);
    expect(down.url).toContain("report.pdf");
    expect(await mockStorageProvider.statObject(path)).toEqual({ size: 1024, mimeType: null });
    await mockStorageProvider.remove([path]);
    expect(await mockStorageProvider.statObject(path)).toBeNull();
    expect(await mockStorageProvider.statObject("never/uploaded.pdf")).toBeNull();
  });
});

describe("clinical categories", () => {
  it("the TypeScript list and the database function agree", () => {
    const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261206000020_documents.sql"), "utf8");
    const match = sql.match(/select p_category in \(([^)]+)\)/);
    expect(match).toBeTruthy();
    const inSql = (match?.[1] ?? "").split(",").map((s) => s.trim().replace(/'/g, "")).sort();
    expect(inSql).toEqual([...CLINICAL_CATEGORIES].sort());
  });

  it("every category has a label, and clinical ones are recognised", () => {
    for (const c of DOCUMENT_CATEGORIES) expect(CATEGORY_LABELS[c]).toBeTruthy();
    expect(isClinicalCategory("radiograph")).toBe(true);
    expect(isClinicalCategory("invoice")).toBe(false);
    expect(isClinicalCategory("anything_else")).toBe(false);
  });
});
