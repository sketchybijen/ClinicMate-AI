import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Patient files in a PRIVATE Supabase Storage bucket, with two interchangeable providers
 * (the same shape as WhatsApp and email). STORAGE_MODE picks one at call time:
 *   live  real signed URLs from Supabase Storage (needs the bucket to exist and be private)
 *   mock  nothing is stored; URLs start with "https://mock.storage.invalid/" and expire immediately
 *
 * The browser never receives a storage key. It gets one signed URL, for one file, for a minute,
 * and only after the server has checked the person's permissions.
 */
export const DOCUMENTS_BUCKET = "patient-documents";
export const UPLOAD_URL_TTL_SECONDS = 120;
export const DOWNLOAD_URL_TTL_SECONDS = 60;
export const MAX_DOCUMENT_BYTES = 25 * 1024 * 1024;

/** What may be uploaded. Office formats and DICOM imaging are deliberately not accepted yet. */
export const ALLOWED_MIME_TYPES: Record<string, string> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/tiff": "tif",
  "image/heic": "heic",
  "text/plain": "txt",
};
export const isAllowedMimeType = (mime: string): boolean => Object.hasOwn(ALLOWED_MIME_TYPES, mime);
export const extensionFor = (mime: string): string => ALLOWED_MIME_TYPES[mime] ?? "bin";

export type StorageMode = "live" | "mock";
export const storageMode = (): StorageMode => (process.env.STORAGE_MODE === "live" ? "live" : "mock");
export const MOCK_STORAGE_ORIGIN = "https://mock.storage.invalid";
export const isMockStorageUrl = (url: string | null | undefined) => Boolean(url?.startsWith(MOCK_STORAGE_ORIGIN));

export class StorageError extends Error {
  constructor(message: string, public readonly retryable: boolean) {
    super(message);
    this.name = "StorageError";
  }
}

export interface StoredObject { size: number; mimeType: string | null }

export interface StorageProvider {
  mode: StorageMode;
  /** A URL the browser may PUT one file to, once. */
  createUploadUrl(path: string): Promise<{ url: string; token: string }>;
  /** A URL the browser may GET one file from, for a short time. */
  createDownloadUrl(path: string, fileName: string): Promise<{ url: string }>;
  /** What is actually stored at this path (used to confirm an upload really happened). */
  statObject(path: string): Promise<StoredObject | null>;
  remove(paths: string[]): Promise<void>;
}

/**
 * Where a file lives. The practice id comes first so one practice's files are never mixed with
 * another's, and the name is random: the storage path never reveals a patient's name.
 */
export function buildStoragePath(input: { practiceId: string; patientId: string | null; mimeType: string }): string {
  const scope = input.patientId ?? "practice";
  return `${input.practiceId}/${scope}/${randomUUID()}.${extensionFor(input.mimeType)}`;
}

/** Everything a file name must not be able to do (path traversal, control characters, silly lengths). */
export function safeFileName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? "file";
  const cleaned = base.replace(/[\u0000-\u001f\u007f"']/g, "").replace(/\.{2,}/g, ".").trim();
  return (cleaned.length > 0 ? cleaned : "file").slice(0, 255);
}

const mockObjects = new Map<string, StoredObject>();

export const mockStorageProvider: StorageProvider = {
  mode: "mock",
  async createUploadUrl(path: string) {
    // A mock "upload" is assumed to succeed, so a later confirm can find the object.
    mockObjects.set(path, { size: 1024, mimeType: null });
    return { url: `${MOCK_STORAGE_ORIGIN}/upload/${encodeURIComponent(path)}`, token: `mock-token-${randomUUID()}` };
  },
  async createDownloadUrl(path: string, fileName: string) {
    return { url: `${MOCK_STORAGE_ORIGIN}/download/${encodeURIComponent(path)}?name=${encodeURIComponent(fileName)}` };
  },
  async statObject(path: string) { return mockObjects.get(path) ?? null; },
  async remove(paths: string[]) { for (const p of paths) mockObjects.delete(p); },
};

/** Live provider over a Supabase service-role client (never reaches the browser). */
export function createSupabaseStorageProvider(db: SupabaseClient): StorageProvider {
  const bucket = () => db.storage.from(DOCUMENTS_BUCKET);
  return {
    mode: "live",
    async createUploadUrl(path: string) {
      const { data, error } = await bucket().createSignedUploadUrl(path);
      if (error || !data) throw new StorageError(`Could not start the upload: ${error?.message ?? "no response"}`, true);
      return { url: data.signedUrl, token: data.token };
    },
    async createDownloadUrl(path: string, fileName: string) {
      const { data, error } = await bucket().createSignedUrl(path, DOWNLOAD_URL_TTL_SECONDS, { download: fileName });
      if (error || !data) throw new StorageError(`Could not open the file: ${error?.message ?? "no response"}`, true);
      return { url: data.signedUrl };
    },
    async statObject(path: string) {
      const slash = path.lastIndexOf("/");
      const folder = slash === -1 ? "" : path.slice(0, slash);
      const name = path.slice(slash + 1);
      const { data, error } = await bucket().list(folder, { search: name, limit: 1 });
      if (error) throw new StorageError(`Could not check the file: ${error.message}`, true);
      const found = data?.find((o) => o.name === name);
      if (!found) return null;
      const meta = found.metadata as { size?: number; mimetype?: string } | null;
      return { size: Number(meta?.size ?? 0), mimeType: meta?.mimetype ?? null };
    },
    async remove(paths: string[]) {
      if (paths.length === 0) return;
      const { error } = await bucket().remove(paths);
      if (error) throw new StorageError(`Could not remove the file: ${error.message}`, true);
    },
  };
}

export function getStorageProvider(db: SupabaseClient): StorageProvider {
  return storageMode() === "live" ? createSupabaseStorageProvider(db) : mockStorageProvider;
}
