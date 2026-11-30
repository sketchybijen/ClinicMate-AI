import { WhatsAppSendError, sendTextMessage, type SendTextInput } from "./client";
import { isWithinServiceWindow } from "./window";

/**
 * Delivers one queued outbound message to WhatsApp, safely and idempotently.
 *
 * Safety rules, in order:
 *   1. Already sent / already failed  -> do nothing (a retried job never sends twice).
 *   2. Customer opted out             -> fail permanently, send nothing.
 *   3. No connected WhatsApp account  -> fail permanently.
 *   4. Outside the 24-hour window     -> fail permanently with a clear reason.
 *   5. Meta rejects with a retryable error -> throw so the job queue retries with backoff;
 *      on the last attempt mark the message failed instead.
 *
 * Known limit: if WhatsApp accepts a message but our process dies before we record the
 * message id, the retry sends it again. WhatsApp offers no idempotency key to prevent this.
 */
export interface DeliveryContext {
  id: string;
  practiceId: string;
  conversationId: string;
  body: string;
  status: string;
  waMessageId: string | null;
  recipient: string;                 // customer wa_id
  optedOut: boolean;
  lastInboundAt: string | null;
  account: { phoneNumberId: string; tokenEncrypted: string } | null;
}

export interface DeliveryStore {
  getContext(messageId: string): Promise<DeliveryContext | null>;
  markSent(messageId: string, waMessageId: string): Promise<void>;
  markFailed(messageId: string, reason: string): Promise<void>;
}

export interface DeliveryDeps {
  store: DeliveryStore;
  decrypt: (ciphertext: string) => string;
  send?: (input: SendTextInput) => Promise<{ messageId: string }>;
  now?: () => Date;
}

export type DeliveryOutcome =
  | { outcome: "sent"; waMessageId: string }
  | { outcome: "already_sent" | "already_failed" | "missing" }
  | { outcome: "failed"; reason: string };

/** Thrown to ask the job queue for a retry. */
export class RetryableDeliveryError extends Error {
  constructor(message: string, public readonly cause?: unknown) { super(message); this.name = "RetryableDeliveryError"; }
}

export async function deliverOutboundMessage(
  messageId: string,
  deps: DeliveryDeps,
  attempt: { isLastAttempt: boolean } = { isLastAttempt: true },
): Promise<DeliveryOutcome> {
  const { store, decrypt, send = sendTextMessage, now = () => new Date() } = deps;
  const ctx = await store.getContext(messageId);
  if (!ctx) return { outcome: "missing" };

  if (ctx.waMessageId || ["sent", "delivered", "read"].includes(ctx.status)) return { outcome: "already_sent" };
  if (ctx.status === "failed") return { outcome: "already_failed" };

  const fail = async (reason: string): Promise<DeliveryOutcome> => {
    await store.markFailed(ctx.id, reason);
    return { outcome: "failed", reason };
  };

  if (ctx.optedOut) return fail("Customer has opted out of messages");
  if (!ctx.account) return fail("WhatsApp is not connected for this practice");
  if (!isWithinServiceWindow(ctx.lastInboundAt, now())) {
    return fail("Outside WhatsApp's 24-hour reply window. The customer must message first, or an approved template is needed.");
  }

  let token: string;
  try {
    token = decrypt(ctx.account.tokenEncrypted);
  } catch {
    return fail("Stored WhatsApp credentials could not be read. Reconnect WhatsApp in Settings.");
  }

  try {
    const { messageId: waMessageId } = await send({
      phoneNumberId: ctx.account.phoneNumberId, accessToken: token, to: ctx.recipient, body: ctx.body,
    });
    await store.markSent(ctx.id, waMessageId);
    return { outcome: "sent", waMessageId };
  } catch (err) {
    if (err instanceof WhatsAppSendError) {
      if (err.retryable && !attempt.isLastAttempt) throw new RetryableDeliveryError(err.message, err);
      return fail(err.retryable ? `${err.message} (gave up after repeated attempts)` : err.message);
    }
    throw err; // unexpected: let the queue retry and record the error
  }
}
