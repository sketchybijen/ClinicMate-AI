import { randomUUID } from "node:crypto";

/**
 * Email through Resend, with two interchangeable providers (like WhatsApp). EMAIL_MODE picks one at
 * call time:
 *   live  real HTTPS calls to api.resend.com (needs RESEND_API_KEY and a verified sending domain)
 *   mock  nothing leaves this machine; sends return an id starting with "mock-email-"
 *
 * NOT VERIFIED against real Resend: the request/response shapes follow Resend's public API
 * documentation and are exercised only against fakes in tests.
 */
export const MOCK_EMAIL_PREFIX = "mock-email-";
export const isMockEmailId = (id: string | null | undefined) => Boolean(id?.startsWith(MOCK_EMAIL_PREFIX));
export type EmailMode = "live" | "mock";
export const emailMode = (): EmailMode => (process.env.EMAIL_MODE === "live" ? "live" : "mock");

export class EmailSendError extends Error {
  constructor(message: string, public readonly retryable: boolean, public readonly kind: "auth" | "rate_limit" | "invalid_recipient" | "domain" | "server" | "network" | "other") {
    super(message);
    this.name = "EmailSendError";
  }
}

export function classifyResendError(status: number, body: { message?: string; name?: string } | null): EmailSendError {
  const detail = body?.message ?? `HTTP ${status}`;
  const message = `Email provider error: ${detail}`;
  if (status === 401 || status === 403) return new EmailSendError(message, false, "auth");
  if (status === 429) return new EmailSendError(message, true, "rate_limit");
  if (status >= 500) return new EmailSendError(message, true, "server");
  if (status === 422 && /domain|from/i.test(detail)) return new EmailSendError(message, false, "domain");
  if (status === 422 || status === 400) return new EmailSendError(message, false, "invalid_recipient");
  return new EmailSendError(message, false, "other");
}

export interface SendEmailInput {
  from: string;                    // "Name <address@domain>"
  to: string;
  replyTo?: string | null;
  subject: string;
  text: string;
  /** For threading: the Message-ID of the email being answered */
  inReplyTo?: string | null;
}

export interface EmailProvider {
  mode: EmailMode;
  send(input: SendEmailInput): Promise<{ messageId: string }>;
  /** Is this domain verified for sending? */
  domainStatus(domain: string): Promise<"verified" | "pending" | "failed" | "unverified">;
}

export const mockEmailProvider: EmailProvider = {
  mode: "mock",
  async send() { return { messageId: `${MOCK_EMAIL_PREFIX}${randomUUID()}` }; },
  async domainStatus() { return "verified"; },
};

export const liveEmailProvider: EmailProvider = {
  mode: "live",
  async send(input) {
    const key = process.env.RESEND_API_KEY;
    if (!key) throw new EmailSendError("RESEND_API_KEY is not set", false, "auth");
    let res: Response;
    try {
      res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          from: input.from, to: [input.to], subject: input.subject, text: input.text,
          ...(input.replyTo ? { reply_to: input.replyTo } : {}),
          ...(input.inReplyTo ? { headers: { "In-Reply-To": input.inReplyTo, References: input.inReplyTo } } : {}),
        }),
        signal: AbortSignal.timeout(10_000), cache: "no-store",
      });
    } catch (err) {
      throw new EmailSendError(`Network error contacting the email provider: ${(err as Error).message}`, true, "network");
    }
    const body = (await res.json().catch(() => null)) as { id?: string; message?: string } | null;
    if (!res.ok || !body?.id) throw classifyResendError(res.status, body);
    return { messageId: body.id };
  },
  async domainStatus(domain) {
    const key = process.env.RESEND_API_KEY;
    if (!key) return "unverified";
    try {
      const res = await fetch("https://api.resend.com/domains", { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(10_000), cache: "no-store" });
      if (!res.ok) return "unverified";
      const body = (await res.json()) as { data?: { name: string; status: string }[] };
      const d = body.data?.find((x) => x.name.toLowerCase() === domain.toLowerCase());
      if (!d) return "unverified";
      return d.status === "verified" ? "verified" : d.status === "failed" ? "failed" : "pending";
    } catch {
      return "unverified";
    }
  },
};

export const getEmailProvider = (): EmailProvider => (emailMode() === "live" ? liveEmailProvider : mockEmailProvider);
export const domainOf = (address: string) => address.split("@")[1]?.toLowerCase() ?? "";
