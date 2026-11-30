/**
 * Knowledge Centre v2: the shapes the API returns and the screens consume (camelCase). One
 * definition so routes, data layer and screens agree. Dates are ISO strings (date-only fields are
 * YYYY-MM-DD). Responses use the standard envelope { data } / { error }.
 *
 * Data layer (src/lib/database/knowledge.ts, used by routes AND server pages), all taking the
 * signed-in user's client and the AuthContext-derived ids:
 *   loadKnowledgeOverview(db, { practiceId, organisationId, userId }): Promise<KnowledgeOverviewDto>
 *   listVersions(db, entityType: "item" | "service" | "location", entityId): Promise<VersionDto[]>
 */

export type KnowledgeScope = "organisation" | "practice" | "location";
export type KnowledgeStatus = "draft" | "published" | "archived";
export type AiHandling = "answer" | "quote_only";

export interface CategoryDto { key: string; label: string; description: string; aiHandling: AiHandling; sortOrder: number }

/** Why the assistant is (not) using an item right now. Computed by src/lib/knowledge/status.ts. */
export type AssistantUse =
  | { using: true }
  | { using: false; reason: "draft" | "archived" | "staff_only" | "not_yet_effective" | "expired" | "awaiting_clinical_review" | "overridden" | "inactive" | "other_location" };

export interface KnowledgeItemDto {
  id: string;
  scope: KnowledgeScope;
  practiceId: string | null;
  locationId: string | null;
  locationName: string | null;
  /** True when it belongs to the organisation and is read-only in this practice (unless an organisation owner). */
  inherited: boolean;
  category: string;
  categoryLabel: string;
  aiHandling: AiHandling;
  slot: string | null;
  overridesItemId: string | null;
  overridesTitle: string | null;
  /** LIVE values (what patients get today). */
  title: string; body: string; keywords: string | null; data: Record<string, unknown>;
  effectiveFrom: string | null; expiresOn: string | null; aiVisible: boolean; sortOrder: number;
  /** Values as they WOULD be after publishing (draft laid over live). Equal to the live values when nothing is pending. */
  pending: { title: string; body: string; keywords: string | null; data: Record<string, unknown>; effectiveFrom: string | null; expiresOn: string | null; sortOrder: number } | null;
  status: KnowledgeStatus;
  hasPendingChanges: boolean;
  versionNo: number;
  publishedAt: string | null;
  publishedByName: string | null;
  clinicallyReviewedOn: string | null;
  clinicallyReviewedByName: string | null;
  /** Quote-only wording that is published but not yet reviewed: the assistant will not use it. */
  needsClinicalReview: boolean;
  createdByName: string | null;
  updatedByName: string | null;
  updatedAt: string;
  assistant: AssistantUse;
}

export interface ServiceDto {
  id: string; locationId: string | null; locationName: string | null; overridesServiceId: string | null;
  name: string; category: string | null; description: string | null; priceCents: number | null; priceIsFrom: boolean;
  durationMinutes: number | null; additionalInfo: string | null; keywords: string | null;
  effectiveFrom: string | null; expiresOn: string | null; aiVisible: boolean; isActive: boolean; sortOrder: number;
  pending: Partial<Omit<ServiceDto, "id" | "pending" | "assistant">> | null;
  status: KnowledgeStatus; hasPendingChanges: boolean; versionNo: number; publishedAt: string | null;
  createdByName: string | null; updatedByName: string | null; updatedAt: string; assistant: AssistantUse;
}

export interface LocationKnowledgeDto {
  id: string; name: string; isPrimary: boolean; isActive: boolean;
  addressLine1: string | null; addressLine2: string | null; city: string | null; postcode: string | null;
  phone: string | null; email: string | null; website: string | null; openingHours: Record<string, unknown>;
  pending: Partial<Pick<LocationKnowledgeDto, "addressLine1" | "addressLine2" | "city" | "postcode" | "phone" | "email" | "website" | "openingHours">> | null;
  hasPendingChanges: boolean; versionNo: number; publishedAt: string | null;
}

export interface VersionDto { versionNo: number; createdAt: string; createdByName: string | null; changeNote: string | null; snapshot: Record<string, unknown> }

export interface KnowledgeOverviewDto {
  practice: { id: string; organisationId: string; name: string; pendingName: string | null };
  categories: CategoryDto[];
  locations: LocationKnowledgeDto[];
  /** Organisation-shared, practice-wide and location items that apply to this practice. */
  items: KnowledgeItemDto[];
  services: ServiceDto[];
  publish: { version: number; publishedAt: string | null; pendingPractice: number; pendingShared: number; recent: { versionNo: number; publishedAt: string; byName: string | null; note: string | null; counts: Record<string, number> }[] };
  validation: { errors: { id: string | null; section: string; label: string; message: string }[]; warnings: { id: string | null; section: string; label: string; message: string }[]; canPublish: boolean };
  can: { edit: boolean; publish: boolean; clinicalReview: boolean; editShared: boolean; manageLocations: boolean };
}
