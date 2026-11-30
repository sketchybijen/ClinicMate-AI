import { EmailSendError, domainOf, type EmailProvider } from "./client";

/**
 * Delivers one queued outbound EMAIL, safely and idempotently. Rules, in order:
 *   1. Already sent / failed           -> do nothing (a retried job never sends twice)
 *   2. Patient withdrew service email  -> fail permanently (covers opt-out, spam complaints)
 *   3. No connected, verified account  -> fail permanently with a clear reason
 *   4. No valid email address on file  -> fail permanently
 *   5. Provider error                  -> retry if retryable, else fail
 * Replies are always staff-written or staff-approved; the assistant never sends email by itself.
 */
export interface EmailDeliveryContext {
  id: string;
  practiceId: string;
  status: string;
  emailMessageId: string | null;
  body: string;
  subject: string | null;
  recipient: string | null;          // primary VALID email contact of the patient
  /** consent_status(patient, 'service_messages', 'email') = 'withdrawn' (includes the stop flag) */
  serviceEmailWithdrawn: boolean;
  inReplyTo: string | null;          // the patient's last email Message-ID
  account: { fromName: string; fromEmail: string; replyTo: string | null; domainStatus: string; status: string } | null;
}

export interface EmailDeliveryStore {
  getContext(messageId: string): Promise<EmailDeliveryContext | null>;
  markSent(messageId: string, emailMessageId: string): Promise<void>;
  markFailed(messageId: string, reason: string): Promise<void>;
}

export type EmailDeliveryOutcome =
  | { outcome: "sent"; emailMessageId: string }
  | { outcome: "already_sent" | "already_failed" | "missing" }
  | { outcome: "failed"; reason: string };

export class RetryableEmailError extends Error {
  constructor(message: string, public readonly cause?: unknown) { super(message); this.name = "RetryableEmailError"; }
}

export const replySubject = (subject: string | null) => {
  const s = (subject ?? "").trim() || "Your enquiry";
  return /^re:/i.test(s) ? s : `Re: ${s}`;
};

export async function deliverOutboundEmail(
  messageId: string,
  deps: { store: EmailDeliveryStore; provider: EmailProvider },
  attempt: { isLastAttempt: boolean } = { isLastAttempt: true },
): Promise<EmailDeliveryOutcome> {
  const { store, provider } = deps;
  const ctx = await store.getContext(messageId);
  if (!ctx) return { outcome: "missing" };
  if (ctx.emailMessageId || ["sent", "delivered", "bounced", "complained"].includes(ctx.status)) return { outcome: "already_sent" };
  if (ctx.status === "failed") return { outcome: "already_failed" };

  const fail = async (reason: string): Promise<EmailDeliveryOutcome> => { await store.markFailed(ctx.id, reason); return { outcome: "failed", reason }; };

  if (ctx.serviceEmailWithdrawn) return fail("This patient has asked not to be emailed (or reported our email as spam)");
  if (!ctx.account || ctx.account.status === "disconnected") return fail("Email is not set up for this practice");
  if (ctx.account.domainStatus !== "verified") return fail("The sending address has not been verified yet. Check it in Settings > Email");
  if (!ctx.recipient) return fail("No valid email address on file for this patient");

  try {
    const { messageId: emailMessageId } = await provider.send({
      from: `${ctx.account.fromName.replace(/[<>"\r\n]/g, "")} <${ctx.account.fromEmail}>`, to: ctx.recipient, replyTo: ctx.account.replyTo,
      subject: replySubject(ctx.subject), text: ctx.body, inReplyTo: ctx.inReplyTo,
    });
    await store.markSent(ctx.id, emailMessageId);
    return { outcome: "sent", emailMessageId };
  } catch (err) {
    if (err instanceof EmailSendError) {
      if (err.retryable && !attempt.isLastAttempt) throw new RetryableEmailError(err.message, err);
      return fail(err.retryable ? `${err.message} (gave up after repeated attempts)` : err.message);
    }
    throw err;
  }
}

export { domainOf };
