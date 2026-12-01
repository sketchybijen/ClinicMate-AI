export const ACCEPT = "application/pdf,image/jpeg,image/png,image/webp,image/tiff,image/heic,text/plain";
export const ACCEPTED_TYPES = ACCEPT.split(",");
export const MAX_BYTES = 25 * 1024 * 1024;

export interface DocumentDto {
  id: string; patientId: string | null; patientName: string | null; category: string; isClinical: boolean;
  title: string; fileName: string; mimeType: string; sizeBytes: number; status: string; source: string;
  uploadedBy: string | null; uploadedByName: string | null; createdAt: string;
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
