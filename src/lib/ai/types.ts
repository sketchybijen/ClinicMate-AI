import { z } from "zod";
import type { OpeningHours } from "@/lib/validation/practice";

/** The contract between the model and our application. Everything the model returns is validated against this. */
export const INTENTS = [
  "greeting", "service_information", "price_enquiry", "opening_hours", "location", "policy_question",
  "appointment_request", "change_or_cancel_request", "complaint", "human_request", "unknown",
] as const;
export type Intent = (typeof INTENTS)[number];

export const ACTIONS = ["none", "collect_appointment_details", "submit_appointment_request", "handoff"] as const;
export type Action = (typeof ACTIONS)[number];

/** Matches the CHECK constraint on handoffs.reason. */
export const HANDOFF_REASONS = [
  "human_request", "complaint", "refund", "clinical_concern", "urgent_clinical", "low_confidence", "change_or_cancel", "other",
] as const;
export type HandoffReason = (typeof HANDOFF_REASONS)[number];

const nullableText = z.string().nullable();

export const aiResponseSchema = z.object({
  intent: z.enum(INTENTS),
  reply: z.string().min(1).max(1500),
  action: z.enum(ACTIONS),
  fields: z.object({
    service_name: nullableText,
    customer_name: nullableText,
    preferred_date: nullableText,
    preferred_time: nullableText,
    notes: nullableText,
  }),
  handoff_required: z.boolean(),
  handoff_reason: z.enum(HANDOFF_REASONS).nullable(),
});
export type AiResponse = z.infer<typeof aiResponseSchema>;

/** Appointment details gathered across turns. Stored in conversations.collected_fields. */
export interface CollectedFields {
  service_name?: string;
  service_id?: string;
  customer_name?: string;
  preferred_date?: string;   // ISO yyyy-mm-dd
  preferred_time?: string;   // "14:30" or "morning"
  notes?: string;
}

export interface ServiceInfo {
  id: string;
  name: string;
  category: string | null;
  description: string | null;
  priceCents: number | null;
  priceIsFrom: boolean;
  durationMinutes: number | null;
  additionalInfo?: string | null;
  /** The owner's "also known as" words, so other wordings find this service. */
  keywords?: string | null;
}

/** Everything the assistant may know. Built from ONE practice's rows only. */
export interface Knowledge {
  practice: {
    name: string; address: string | null; phone: string | null; email: string | null;
    website: string | null; timezone: string; currency: string; openingHours: OpeningHours;
  };
  settings: {
    greetingMessage: string | null; cancellationPolicy: string | null; depositPolicy: string | null; bookingInstructions: string | null;
    lateArrivalPolicy?: string | null; refundPolicy?: string | null; paymentMethods?: string | null;
    appointmentPreparation?: string | null; parkingDirections?: string | null;
  };
  services: ServiceInfo[];
  faqs: { question: string; answer: string; keywords?: string | null }[];
  /**
   * Everything else the practice has published that the assistant may use (promotions, clinician
   * information, payment options, aftercare and preparation wording, notes). `verbatimOnly` marks
   * clinical wording: repeat it exactly, add nothing.
   */
  entries?: KnowledgeEntry[];
  /**
   * Preview only ("Test your AI"): items that exist but are NOT being used, and why, so the owner
   * understands what the assistant will not say. Never sent to the model.
   */
  notUsed?: { title: string; category: string; reason: string }[];
}

export interface KnowledgeEntry {
  title: string; body: string;
  /** "promotion", "instruction" or "info" (kept for the mock engine and older callers). */
  kind: string;
  keywords?: string | null;
  /** Category key (e.g. "aftercare") and label (e.g. "Aftercare"). */
  category?: string;
  categoryLabel?: string;
  verbatimOnly?: boolean;
}

/** What application code should DO after a turn. Built only from validated data. */
export interface Effects {
  /** New draft for the conversation, or null to leave it unchanged. */
  collectedFields: CollectedFields | null;
  /** pauseAi: sensitive handovers pause the AI; an "information not available" handover does not. */
  handoff: { reason: HandoffReason; details: string; pauseAi: boolean } | null;
  /** Present only when every required detail is valid; saved as a PENDING request. */
  appointment: (Required<Pick<CollectedFields, "service_name" | "customer_name" | "preferred_date" | "preferred_time">> & Pick<CollectedFields, "service_id" | "notes">) | null;
}

export interface ChatMessage { role: "user" | "assistant"; content: string }

/** What a provider receives. Real providers render it into a prompt; the mock reads it directly. */
export interface AiRequest {
  systemPrompt: string;
  messages: ChatMessage[];
  knowledge: Knowledge;
  collected: CollectedFields;
  today: string;               // practice-local date, ISO
}

export interface AiProvider {
  readonly name: "mock" | "openai";
  readonly model: string;
  /** Returns the model's raw, UNVALIDATED answer (object or JSON string). */
  generate(request: AiRequest): Promise<unknown>;
}
