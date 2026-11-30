/**
 * Mapping between the API's camelCase fields and the database's snake_case columns. Only listed
 * fields are ever written, so a request cannot touch any other column. The same snake_case keys
 * are used inside a row's `draft` JSON, which publish_knowledge() applies by column name.
 */
export type Entity = "item" | "service" | "location";

/** Fields of a knowledge item that are edited through the draft (live columns are never user-writable). */
export const ITEM_DRAFT_MAP: Record<string, string> = {
  title: "title", body: "body", keywords: "keywords", data: "data",
  effectiveFrom: "effective_from", expiresOn: "expires_on", sortOrder: "sort_order",
};

export const SERVICE_DRAFT_MAP: Record<string, string> = {
  name: "name", category: "category", description: "description", priceCents: "price_cents", priceIsFrom: "price_is_from",
  durationMinutes: "duration_minutes", additionalInfo: "additional_info", keywords: "keywords", isActive: "is_active",
  sortOrder: "sort_order", effectiveFrom: "effective_from", expiresOn: "expires_on",
};

export const LOCATION_DRAFT_MAP: Record<string, string> = {
  addressLine1: "address_line1", addressLine2: "address_line2", city: "city", postcode: "postcode",
  phone: "phone", email: "email", website: "website", openingHours: "opening_hours",
};

export function mapKeys(input: Record<string, unknown>, map: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) if (k in map && v !== undefined) out[map[k]] = v;
  return out;
}

const camel = (k: string) => k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
/** { effective_from: "x" } -> { effectiveFrom: "x" } for the keys of a draft. */
export function camelKeys(input: Record<string, unknown> | null | undefined): Record<string, unknown> {
  return Object.fromEntries(Object.entries(input ?? {}).map(([k, v]) => [camel(k), v]));
}

/** A row's effective values: live columns with its pending draft laid over them. */
export function withDraft<T extends { draft: Record<string, unknown> | null }>(row: T): T {
  return { ...row, ...(row.draft ?? {}) };
}

/** Does this row have anything waiting to be published? Archived rows never do. */
export const isPending = (row: { status: string; draft: unknown }) => row.status !== "archived" && (row.status === "draft" || row.draft != null);
