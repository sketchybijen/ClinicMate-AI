/**
 * Background processing of one inbound customer message.
 *
 * Phase 2 implements the gatekeeping that must hold no matter what generates the reply:
 * never answer when the conversation is paused, the salon switched AI off, the customer
 * opted out, or the message was already answered. Phase 3 supplies `generateReply`
 * (the AI service). Until then no generator is configured and the outcome is
 * "awaiting_ai": the message is stored and visible to staff, and nothing is sent.
 */
import type { Effects } from "@/lib/ai/types";

export interface InboundContext {
  message: { id: string; direction: string; type: string; body: string; salonId: string; conversationId: string };
  conversation: { aiPaused: boolean };
  aiEnabled: boolean;
  optedOut: boolean;
  alreadyReplied: boolean;
}

export interface ProcessorStore {
  getInboundContext(messageId: string): Promise<InboundContext | null>;
  /** Queue an outbound AI reply; idempotent per inbound message. */
  queueAiReply(input: { salonId: string; conversationId: string; inReplyTo: string; body: string; meta?: Record<string, unknown>; effects?: Effects }): Promise<{ duplicate: boolean; jobId?: string | null }>;
}

export interface GeneratedReply { body: string; meta?: Record<string, unknown>; effects?: Effects }
export type ReplyGenerator = (ctx: InboundContext) => Promise<GeneratedReply | null>;

export type ProcessOutcome =
  | "missing"
  | "skipped_not_inbound"
  | "skipped_paused"
  | "skipped_ai_disabled"
  | "skipped_opted_out"
  | "skipped_already_replied"
  | "awaiting_ai"
  | "no_reply"
  | "reply_queued";

export async function processInboundMessage(
  messageId: string,
  deps: { store: ProcessorStore; generateReply?: ReplyGenerator },
): Promise<{ outcome: ProcessOutcome; replyJobId?: string | null }> {
  const ctx = await deps.store.getInboundContext(messageId);
  if (!ctx) return { outcome: "missing" };
  if (ctx.message.direction !== "inbound") return { outcome: "skipped_not_inbound" };
  if (ctx.optedOut) return { outcome: "skipped_opted_out" };
  if (ctx.conversation.aiPaused) return { outcome: "skipped_paused" };
  if (!ctx.aiEnabled) return { outcome: "skipped_ai_disabled" };
  if (ctx.alreadyReplied) return { outcome: "skipped_already_replied" };
  if (!deps.generateReply) return { outcome: "awaiting_ai" };

  const reply = await deps.generateReply(ctx);
  if (!reply) return { outcome: "no_reply" };
  const queued = await deps.store.queueAiReply({
    salonId: ctx.message.salonId, conversationId: ctx.message.conversationId,
    inReplyTo: ctx.message.id, body: reply.body, meta: reply.meta, effects: reply.effects,
  });
  return { outcome: queued.duplicate ? "skipped_already_replied" : "reply_queued", replyJobId: queued.jobId };
}
