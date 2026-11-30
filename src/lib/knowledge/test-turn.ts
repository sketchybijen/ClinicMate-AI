import { decide } from "@/lib/ai/receptionist";
import type { ReceptionistStore } from "@/lib/ai/receptionist";
import { RECEPTIONIST_PROMPT } from "@/lib/ai/prompts";
import { retrievalTerms } from "@/lib/ai/retrieval";
import { pausesAi } from "@/lib/ai/safety";
import { usedSources } from "@/lib/ai/sources";
import type { AiProvider, ChatMessage, CollectedFields } from "@/lib/ai/types";

/**
 * One turn of "Test Your AI Receptionist".
 *
 * It runs the SAME decision code as a real patient conversation (retrieval, model, validation,
 * safety and handover rules) but writes NOTHING: no patient record, conversation, message, handover or
 * appointment request is created, and nothing is sent. The conversation lives in the browser.
 * By default it uses only PUBLISHED knowledge, exactly what patients get; `preview` also applies
 * unpublished drafts so a change can be tried before it is published.
 */
export interface TestTurnInput {
  store: ReceptionistStore;
  provider: AiProvider;
  practiceId: string;
  messages: ChatMessage[];          // the test conversation so far; the last one is the new patient message
  collected?: CollectedFields;
  preview?: boolean;
  now?: Date;
}

const COLLECTED_KEYS = ["service_name", "service_id", "customer_name", "preferred_date", "preferred_time", "notes"] as const;
/** Keep only the fields we know, as strings, so arbitrary client JSON cannot reach the decision code. */
export function sanitizeCollected(raw: Record<string, unknown> | undefined): CollectedFields {
  const out: CollectedFields = {};
  for (const k of COLLECTED_KEYS) { const v = raw?.[k]; if (typeof v === "string" && v.length <= 300) out[k] = v; }
  return out;
}

export async function runTestTurn(input: TestTurnInput) {
  const { store, provider, practiceId, messages } = input;
  const message = messages[messages.length - 1].content;
  const collected = sanitizeCollected(input.collected as Record<string, unknown> | undefined);

  const terms = retrievalTerms(messages, message);
  const knowledge = await store.loadKnowledge(practiceId, terms, { preview: input.preview === true });
  const decision = await decide({ message, knowledge, collected, history: messages, now: input.now ?? new Date() }, provider);

  const handoff = decision.effects.handoff;
  const sources = usedSources(decision.reply, knowledge);
  const appointment = decision.effects.appointment;

  return {
    reply: decision.reply,
    intent: decision.intent,
    /** Which of the practice's records the reply appears to have used. */
    usedKnowledge: sources,
    knowledgeUsed: sources.length > 0,
    /** What a real conversation would do. Nothing is actually created here. */
    escalation: handoff
      ? {
          wouldEscalate: true,
          reason: handoff.reason,
          pausesAi: pausesAi(handoff.reason),
          explanation: pausesAi(handoff.reason)
            ? "A person would take over. The AI would stop replying until staff resume it."
            : "The team would be asked to follow up. The AI would carry on answering other questions.",
          details: handoff.details,
          ruleBased: decision.meta.model_called === false,
        }
      : { wouldEscalate: false },
    appointment: appointment
      ? { wouldCreateRequest: true, status: "PENDING", fields: appointment }
      : { wouldCreateRequest: false },
    collectedFields: appointment ? (appointment.customer_name ? { customer_name: appointment.customer_name } : {}) : (decision.effects.collectedFields ?? collected),
    /** What the AI looked at for this question. */
    retrieved: {
      searchTerms: terms.slice(0, 16),
      services: knowledge.services.length,
      faqs: knowledge.faqs.map((f) => f.question),
      notes: (knowledge.entries ?? []).map((e) => e.title),
      /** Preview only: items that exist but are NOT used by the assistant, and why. */
      notUsed: knowledge.notUsed ?? [],
    },
    engine: { provider: provider.name, model: provider.model, promptVersion: RECEPTIONIST_PROMPT.version, modelCalled: decision.meta.model_called !== false },
    knowledgeSource: input.preview ? "published + unpublished changes (preview)" : "published only",
    saved: false,
  };
}
