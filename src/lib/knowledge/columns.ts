/**
 * Mapping between the API's camelCase fields and the database's snake_case columns, per kind of
 * knowledge. Only listed fields are ever written, so a request cannot touch any other column.
 * The same keys are used inside a row's `draft` JSON, which publish_knowledge() applies by column name.
 */
export type Kind = "services" | "faqs" | "knowledge_entries";

const MAPS: Record<Kind, Record<string, string>> = {
  services: {
    name: "name", category: "category", description: "description", priceCents: "price_cents", priceIsFrom: "price_is_from",
    durationMinutes: "duration_minutes", additionalInfo: "additional_info", keywords: "keywords", isActive: "is_active", sortOrder: "sort_order",
  },
  faqs: { question: "question", answer: "answer", keywords: "keywords", isActive: "is_active", sortOrder: "sort_order" },
  knowledge_entries: { kind: "kind", title: "title", body: "body", keywords: "keywords", expiresOn: "expires_on", isActive: "is_active", sortOrder: "sort_order" },
};

/** Columns in the order they appear in the maps; used for insert column grants. */
export function toColumns(kind: Kind, input: Record<string, unknown>): Record<string, unknown> {
  const map = MAPS[kind];
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (key in map && value !== undefined) out[map[key]] = value;
  }
  return out;
}

export const BUSINESS_MAP: Record<string, string> = {
  name: "name", addressLine1: "address_line1", addressLine2: "address_line2", city: "city", postcode: "postcode",
  phone: "phone", email: "email", website: "website", openingHours: "opening_hours", parkingDirections: "parking_directions",
};
export const POLICY_MAP: Record<string, string> = {
  cancellationPolicy: "cancellation_policy", depositPolicy: "deposit_policy", lateArrivalPolicy: "late_arrival_policy", refundPolicy: "refund_policy",
  paymentMethods: "payment_methods", appointmentPreparation: "appointment_preparation", bookingInstructions: "booking_instructions", greetingMessage: "greeting_message",
};

export function mapKeys(input: Record<string, unknown>, map: Record<string, string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) if (k in map && v !== undefined) out[map[k]] = v;
  return out;
}

/** A row's effective values: live columns with its pending draft laid over them. */
export function withDraft<T extends { draft: Record<string, unknown> | null }>(row: T): T {
  return { ...row, ...(row.draft ?? {}) };
}

/** Does this row have anything waiting to be published? */
export const isPending = (row: { status: string; draft: unknown }) => row.status === "draft" || row.draft != null;
