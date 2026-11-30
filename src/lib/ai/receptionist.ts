import { isAcceptableRequestDate, normalizeTimeValue, todayInTimezone } from "./dates";
import { matchService } from "./providers/mock";
import { RECEPTIONIST_PROMPT } from "./prompts";
import { retrievalTerms } from "./retrieval";
import { APPOINTMENT_SUBMITTED, FALLBACK_REPLY, HANDOFF_REPLIES, NO_INFORMATION_REPLY, detectHandoff, pausesAi, validateReply } from "./safety";
import { isComplete, missingFields, QUESTIONS, submittedReply } from "./templates";
import {
  aiResponseSchema, type AiProvider, type AiResponse, type ChatMessage, type CollectedFields, type Effects, type HandoffReason, type Intent, type Knowledge,
} from "./types";
import type { GeneratedReply, InboundContext, ReplyGenerator } from "@/lib/conversation/processor";

/**
 * The receptionist: turns one inbound patient message into a validated decision.
 *
 *   1. Clinical, urgent and sensitive topics (symptoms, emergencies, clinical questions, complaint, refund
 *      request, person, change/cancel) are caught by deterministic rules and never reach the model.
 *      These hand over AND pause the AI.
 *   2. Otherwise the model is asked for a JSON answer, which is schema-validated. The model sees the
 *      recent conversation and the practice's PUBLISHED knowledge, retrieved for this question.
 *   3. Its reply is checked (no invented prices, no booking claims, no availability claims, no clinical advice).
 *   4. Appointment fields are re-validated by us (real service, real future date, sane time).
 *   5. If the information is genuinely not available, the patient gets an honest answer and the team
 *      is asked to follow up WITHOUT pausing the AI. A merely unclear question gets a clarifying
 *      question, not a handover.
 *
 * The model can only influence WHAT IS SAID; application code decides what HAPPENS.
 */
export interface ReceptionistStore {
  /**
   * Knowledge for ONE practice (published content only, unless `preview`), with FAQs and notes retrieved
   * against `terms` (the patient's words plus synonyms, including recent context).
   */
  loadKnowledge(practiceId: string, terms: string[], options?: { preview?: boolean }): Promise<Knowledge>;
  loadConversation(practiceId: string, conversationId: string): Promise<{ collected: CollectedFields; history: ChatMessage[] }>;
}

export interface Decision {
  reply: string;
  intent: Intent;
  effects: Effects;
  meta: Record<string, unknown>;
}

const INTENT_TO_REASON: Partial<Record<Intent, HandoffReason>> = {
  human_request: "human_request", complaint: "complaint", change_or_cancel_request: "change_or_cancel",
};
const REASON_TO_INTENT: Partial<Record<HandoffReason, Intent>> = {
  human_request: "human_request", complaint: "complaint", refund: "complaint", clinical_concern: "unknown", urgent_clinical: "unknown", change_or_cancel: "change_or_cancel_request",
};

const cleanName = (s: string | null | undefined) => {
  const v = (s ?? "").trim().replace(/\s+/g, " ");
  return /^[\p{L}][\p{L}'’ .-]{0,59}$/u.test(v) ? v : null;
};

/** Validates whatever the model proposed for the appointment fields and merges with what we already hold. */
export function mergeFields(proposed: AiResponse["fields"], collected: CollectedFields, k: Knowledge, today: string): CollectedFields {
  const merged: CollectedFields = { ...collected };
  if (proposed.service_name) {
    const svc = matchService(proposed.service_name, k.services);
    if (svc) { merged.service_name = svc.name; merged.service_id = svc.id; }
  }
  if (proposed.preferred_date && isAcceptableRequestDate(proposed.preferred_date, today)) merged.preferred_date = proposed.preferred_date;
  if (proposed.preferred_time) { const t = normalizeTimeValue(proposed.preferred_time); if (t) merged.preferred_time = t; }
  const name = cleanName(proposed.customer_name);
  if (name) merged.customer_name = name;
  if (proposed.notes) merged.notes = proposed.notes.trim().slice(0, 300);
  return merged;
}

const NO_EFFECTS: Effects = { collectedFields: null, handoff: null, appointment: null };

/** A handover with our own fixed wording. Sensitive reasons pause the AI; others do not. */
const handoffDecision = (reason: HandoffReason, details: string, meta: Record<string, unknown>, intent: Intent): Decision => ({
  reply: HANDOFF_REPLIES[reason], intent,
  effects: { collectedFields: null, handoff: { reason, details, pauseAi: pausesAi(reason) }, appointment: null },
  meta: { ...meta, forced_handoff: true, pauses_ai: pausesAi(reason) },
});

// Does a reply ask for something we already hold? Used to stop the same question being asked twice.
const ASKS: Record<"service_name" | "preferred_date" | "preferred_time" | "customer_name", RegExp> = {
  service_name: /\b(which|what) (service|treatment)\b|\bwhat would you like to (book|have)\b/i,
  preferred_date: /\b(what|which) (date|day)\b|\bwhen would you (like|prefer)\b/i,
  preferred_time: /\b(what|which) time\b|\bwhat time (would|works|suits)\b/i,
  customer_name: /\b(what(?:'s| is)? (?:your|the) name|name should i|may i have your name|your name\b)/i,
};
const asksForKnown = (reply: string, held: CollectedFields) =>
  (Object.keys(ASKS) as (keyof typeof ASKS)[]).some((f) => held[f] && ASKS[f].test(reply));

export interface DecideInput {
  message: string;
  knowledge: Knowledge;
  collected: CollectedFields;
  history: ChatMessage[];
  now: Date;
}

export async function decide(input: DecideInput, provider: AiProvider): Promise<Decision> {
  const { knowledge: k, collected } = input;
  const today = todayInTimezone(input.now, k.practice.timezone);
  const baseMeta = { prompt_version: RECEPTIONIST_PROMPT.version, provider: provider.name, model: provider.model };

  // 1. Deterministic handover rules: no model involved.
  const rule = detectHandoff(input.message);
  if (rule) {
    const intent = REASON_TO_INTENT[rule.reason] ?? "unknown";
    return handoffDecision(rule.reason, `Patient message matched: "${rule.matched}"`, { ...baseMeta, intent, rule: rule.reason, model_called: false }, intent);
  }

  // A failure inside the AI service is not the patient's fault and not a reason to silence the receptionist:
  // send the holding message, tell staff why, but keep answering later questions.
  const fallback = (why: string): Decision => ({
    reply: FALLBACK_REPLY, intent: "unknown",
    effects: { collectedFields: null, handoff: { reason: "low_confidence", details: `AI fallback: ${why}`, pauseAi: false }, appointment: null },
    meta: { ...baseMeta, validation: `fallback: ${why}`, model_called: true, forced_handoff: true, pauses_ai: false },
  });

  // 2. Ask the model; anything wrong with its answer becomes a safe fallback.
  let ai: AiResponse;
  try {
    const raw = await provider.generate({ systemPrompt: RECEPTIONIST_PROMPT.text, messages: input.history, knowledge: k, collected, today });
    const parsed = aiResponseSchema.safeParse(typeof raw === "string" ? JSON.parse(raw) : raw);
    if (!parsed.success) return fallback("model output did not match the required format");
    ai = parsed.data;
  } catch (err) {
    return fallback(`model call failed (${err instanceof Error ? err.message.slice(0, 120) : "unknown error"})`);
  }
  const meta = { ...baseMeta, intent: ai.intent, action: ai.action, model_called: true, validation: "ok" };

  // 3. The model asked for a handover.
  const requested = ai.handoff_required || ai.action === "handoff";
  const reason: HandoffReason | null = ai.handoff_reason ?? INTENT_TO_REASON[ai.intent] ?? (requested ? "low_confidence" : null);
  if (reason) {
    if (pausesAi(reason)) {
      // Sensitive: our fixed wording, and the AI stops until staff resume it.
      return handoffDecision(reason, `Model requested handover (intent: ${ai.intent})`, meta, ai.intent);
    }
    // Information not available: an honest, helpful reply (if it passes validation) and a follow-up for staff,
    // but the AI keeps answering.
    const check = validateReply(ai.reply, k);
    const reply = check.ok ? ai.reply.trim() : NO_INFORMATION_REPLY;
    return {
      reply, intent: ai.intent,
      effects: { collectedFields: null, handoff: { reason, details: `Information not available to the AI (intent: ${ai.intent})`, pauseAi: false }, appointment: null },
      meta: { ...meta, unanswered: true, pauses_ai: false, ...(check.ok ? {} : { reply_replaced: check.reason }) },
    };
  }

  // 4. Check the reply text against the hard rules.
  const replyCheck = validateReply(ai.reply, k);
  if (!replyCheck.ok) return fallback(`reply rejected: ${replyCheck.reason}`);

  // 5. Appointment flow: validate the fields ourselves and decide what happens.
  if (ai.intent === "appointment_request" || ai.action === "collect_appointment_details" || ai.action === "submit_appointment_request") {
    const merged = mergeFields(ai.fields, collected, k, today);
    if (isComplete(merged)) {
      return {
        reply: submittedReply(merged), intent: "appointment_request",
        effects: {
          collectedFields: null, handoff: null,
          appointment: { service_name: merged.service_name!, service_id: merged.service_id, customer_name: merged.customer_name!, preferred_date: merged.preferred_date!, preferred_time: merged.preferred_time!, notes: merged.notes },
        },
        meta: { ...meta, appointment: "submitted" },
      };
    }
    // Still collecting. Use the model's question if it is a question and does not re-ask for something we hold.
    const next = missingFields(merged)[0];
    const useModel = ai.reply.includes("?") && !ai.reply.includes(APPOINTMENT_SUBMITTED) && !asksForKnown(ai.reply, merged);
    return {
      reply: useModel ? ai.reply : QUESTIONS[next], intent: "appointment_request",
      effects: { collectedFields: merged, handoff: null, appointment: null },
      meta: { ...meta, missing: missingFields(merged), ...(useModel ? {} : { question_from_template: true }) },
    };
  }

  // 6. Ordinary answer, or a clarifying question (intent "unknown" without a handover request).
  return { reply: ai.reply, intent: ai.intent, effects: NO_EFFECTS, meta: { ...meta, clarification: ai.intent === "unknown" } };
}

/** Builds the reply generator the job processor calls for each inbound message. */
export function createReceptionist(deps: { provider: AiProvider; store: ReceptionistStore; now?: () => Date }): ReplyGenerator {
  return async (ctx: InboundContext): Promise<GeneratedReply | null> => {
    const { practiceId, conversationId, body, type } = ctx.message;

    // Non-text messages (images, voice notes...) cannot be read: ask for text, do not guess.
    if (!body.trim() || (type !== "text" && type !== "button" && type !== "interactive")) {
      return {
        body: "Thanks for your message. I can only read text messages here. Could you type what you need?",
        meta: { prompt_version: RECEPTIONIST_PROMPT.version, provider: deps.provider.name, model_called: false, non_text: type },
        effects: { collectedFields: null, handoff: null, appointment: null },
      };
    }

    const convo = await deps.store.loadConversation(practiceId, conversationId);
    // Retrieval sees the recent conversation too, so a follow-up keeps its topic.
    const terms = retrievalTerms(convo.history, body);
    const knowledge = await deps.store.loadKnowledge(practiceId, terms);

    const decision = await decide({ message: body, knowledge, collected: convo.collected, history: convo.history, now: (deps.now ?? (() => new Date()))() }, deps.provider);
    return { body: decision.reply, meta: { ...decision.meta, intent: decision.intent }, effects: decision.effects };
  };
}
