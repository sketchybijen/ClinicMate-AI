/**
 * Background processing of one inbound patient message.
 *
 * Phase 2 implements the gatekeeping that must hold no matter what generates the reply:
 * never answer when the conversation is paused, the practice switched AI off, the patient
 * opted out, or the message was already answered. Phase 3 supplies `generateReply`
 * (the AI service). Until then no generator is configured and the outcome is
 * "awaiting_ai": the message is stored and visible to staff, and nothing is sent.
 */
import type { Effects } from "@/lib/ai/types";
import { isStopRequest } from "./opt-out";

export interface InboundContext {
  message: { id: string; direction: string; type: string; body: string; practiceId: string; conversationId: string };
  conversation: { aiPaused: boolean };
  aiEnabled: boolean;
  optedOut: boolean;
  alreadyReplied: boolean;
  patientId?: string;
  /** Email is never auto-replied: the assistant only drafts a suggestion for a person. */
  channel?: "whatsapp" | "email";
}

export interface ProcessorStore {
  getInboundContext(messageId: string): Promise<InboundContext | null>;
  /** Queue an outbound AI reply; idempotent per inbound message. */
  /** Record that the patient asked us to stop messaging them (consent ledger: withdrawn, all messages). */
  recordOptOut?(input: { practiceId: string; patientId: string; messageId: string }): Promise<void>;
  queueAiReply(input: { practiceId: string; conversationId: string; inReplyTo: string; body: string; meta?: Record<string, unknown>; effects?: Effects; asSuggestion?: boolean }): Promise<{ duplicate: boolean; jobId?: string | null }>;
}

export interface GeneratedReply { body: string; meta?: Record<string, unknown>; effects?: Effects }
export type ReplyGenerator = (ctx: InboundContext) => Promise<GeneratedReply | null>;

export type ProcessOutcome =
  | "missing"
  | "skipped_not_inbound"
  | "skipped_paused"
  | "skipped_ai_disabled"
  | "skipped_opted_out"
  | "opted_out_recorded"
  | "skipped_already_replied"
  | "awaiting_ai"
  | "no_reply"
  | "reply_queued"
  | "suggestion_saved";

export async function processInboundMessage(
  messageId: string,
  deps: { store: ProcessorStore; generateReply?: ReplyGenerator },
): Promise<{ outcome: ProcessOutcome; replyJobId?: string | null }> {
  const ctx = await deps.store.getInboundContext(messageId);
  if (!ctx) return { outcome: "missing" };
  if (ctx.message.direction !== "inbound") return { outcome: "skipped_not_inbound" };
  if (ctx.optedOut) return { outcome: "skipped_opted_out" };
  // "STOP": honour it before anything else, whether or not the AI is paused or switched off.
  if (isStopRequest(ctx.message.body) && ctx.patientId && deps.store.recordOptOut) {
    await deps.store.recordOptOut({ practiceId: ctx.message.practiceId, patientId: ctx.patientId, messageId: ctx.message.id });
    return { outcome: "opted_out_recorded" };
  }
  if (ctx.conversation.aiPaused) return { outcome: "skipped_paused" };
  if (!ctx.aiEnabled) return { outcome: "skipped_ai_disabled" };
  if (ctx.alreadyReplied) return { outcome: "skipped_already_replied" };
  if (!deps.generateReply) return { outcome: "awaiting_ai" };

  const reply = await deps.generateReply(ctx);
  if (!reply) return { outcome: "no_reply" };
  const queued = await deps.store.queueAiReply({
    practiceId: ctx.message.practiceId, conversationId: ctx.message.conversationId,
    inReplyTo: ctx.message.id, body: reply.body, meta: reply.meta, effects: reply.effects, asSuggestion: ctx.channel === "email",
  });
  if (queued.duplicate) return { outcome: "skipped_already_replied" };
  return ctx.channel === "email" ? { outcome: "suggestion_saved" } : { outcome: "reply_queued", replyJobId: queued.jobId };
}
