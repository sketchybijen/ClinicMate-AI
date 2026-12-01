import { z } from "zod";
import { MAX_DOCUMENT_BYTES, isAllowedMimeType } from "@/lib/storage/client";

export const DOCUMENT_CATEGORIES = [
  "radiograph", "clinical_photo", "treatment_plan", "medical_history", "referral", "clinical_other",
  "consent_form", "identification", "invoice", "insurance", "correspondence", "practice_document", "other",
] as const;
export type DocumentCategory = (typeof DOCUMENT_CATEGORIES)[number];

/** Must match is_clinical_category() in migration 20. The test keeps the two lists identical. */
export const CLINICAL_CATEGORIES: readonly DocumentCategory[] = [
  "radiograph", "clinical_photo", "treatment_plan", "medical_history", "referral", "clinical_other",
];
export const isClinicalCategory = (c: string): boolean => (CLINICAL_CATEGORIES as readonly string[]).includes(c);

export const CATEGORY_LABELS: Record<DocumentCategory, string> = {
  radiograph: "Radiograph", clinical_photo: "Clinical photograph", treatment_plan: "Treatment plan",
  medical_history: "Medical history", referral: "Referral", clinical_other: "Other clinical document",
  consent_form: "Consent form", identification: "Identification", invoice: "Invoice", insurance: "Insurance",
  correspondence: "Correspondence", practice_document: "Practice document", other: "Other",
};

export const uploadUrlSchema = z.object({
  patientId: z.uuid().nullable().default(null),
  category: z.enum(DOCUMENT_CATEGORIES),
  title: z.string().trim().min(1).max(200),
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().refine(isAllowedMimeType, { message: "That kind of file cannot be uploaded" }),
  sizeBytes: z.number().int().min(1).max(MAX_DOCUMENT_BYTES),
}).strict().refine((v) => v.patientId !== null || v.category === "practice_document", {
  message: "Choose a patient, or use the practice document category", path: ["patientId"],
});

export const documentUpdateSchema = z.object({
  title: z.string().trim().min(1).max(200),
  category: z.enum(DOCUMENT_CATEGORIES),
}).partial().strict();

export const documentDeleteSchema = z.object({ reason: z.string().trim().max(200).nullable().default(null) }).strict();

export const documentListQuery = z.object({
  patientId: z.uuid().optional(),
  category: z.enum(DOCUMENT_CATEGORIES).optional(),
  scope: z.enum(["patient", "practice", "all"]).default("all"),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
});
