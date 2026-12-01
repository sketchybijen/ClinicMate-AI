import { randomUUID } from "node:crypto";

/**
 * WhatsApp Cloud API (Graph API) client with two interchangeable providers behind one interface.
 * WHATSAPP_MODE picks the provider at call time, so going live is configuration, not code:
 *   live  liveWhatsAppProvider: real HTTPS calls to graph.facebook.com
 *   mock  mockWhatsAppProvider: nothing leaves this machine; sends return an id starting with
 *         "wamid.MOCK." so simulated messages can always be told apart from real ones.
 * Callers use sendTextMessage() / getWhatsAppProvider() and never branch on the mode themselves.
 */
export const MOCK_ID_PREFIX = "wamid.MOCK.";
export const isMockMessageId = (id: string | null | undefined) => Boolean(id?.startsWith(MOCK_ID_PREFIX));

export type WhatsAppMode = "live" | "mock";
const mode = (): WhatsAppMode => (process.env.WHATSAPP_MODE === "live" ? "live" : "mock");
export const graphBase = () => `https://graph.facebook.com/${process.env.WHATSAPP_GRAPH_VERSION || "v21.0"}`;

export class WhatsAppSendError extends Error {
  constructor(
    message: string,
    /** True when trying again later could succeed (network, rate limit, 5xx). */
    public readonly retryable: boolean,
    public readonly kind: "window_closed" | "auth" | "rate_limit" | "invalid_recipient" | "server" | "network" | "other",
    public readonly code?: number,
  ) {
    super(message);
    this.name = "WhatsAppSendError";
  }
}

interface GraphError { error?: { message?: string; code?: number; error_data?: { details?: string } } }

/** Maps a Graph API failure to a retry decision. Codes from Meta's Cloud API error reference. */
export function classifyGraphError(status: number, body: GraphError | null): WhatsAppSendError {
  const code = body?.error?.code;
  const detail = body?.error?.error_data?.details ?? body?.error?.message ?? `HTTP ${status}`;
  const message = `WhatsApp API error${code ? ` ${code}` : ""}: ${detail}`;

  if (code === 131047 || code === 131051) return new WhatsAppSendError(message, false, "window_closed", code); // outside 24h window
  if (code === 190 || code === 102 || status === 401) return new WhatsAppSendError(message, false, "auth", code); // token invalid/expired
  if (code === 130429 || code === 131056 || code === 80007 || status === 429) return new WhatsAppSendError(message, true, "rate_limit", code);
  if (code === 131026 || code === 131021) return new WhatsAppSendError(message, false, "invalid_recipient", code);
  if (code === 131000 || code === 2 || code === 1 || status >= 500) return new WhatsAppSendError(message, true, "server", code);
  return new WhatsAppSendError(message, false, "other", code);
}

export async function graphFetch(url: string, init: RequestInit, timeoutMs = 10_000): Promise<{ status: number; body: unknown }> {
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
    const body = await res.json().catch(() => null);
    return { status: res.status, body };
  } catch (err) {
    throw new WhatsAppSendError(`Network error contacting WhatsApp: ${(err as Error).message}`, true, "network");
  }
}

export interface SendTextInput {
  phoneNumberId: string;
  accessToken: string;
  /** Recipient WhatsApp number, digits only (country code first). */
  to: string;
  body: string;
}

export interface VerifiedNumber { displayPhoneNumber: string | null; verifiedName: string | null }

export interface WhatsAppProvider {
  readonly mode: WhatsAppMode;
  /** Sends a free-form text message. Returns the WhatsApp message id (wamid). */
  sendText(input: SendTextInput): Promise<{ messageId: string; mode: WhatsAppMode }>;
  /** Checks a phone number id and token. The mock provider cannot verify anything and says so by returning nulls. */
  verifyCredentials(phoneNumberId: string, accessToken: string): Promise<VerifiedNumber>;
}

async function liveSendText(input: SendTextInput): Promise<{ messageId: string; mode: WhatsAppMode }> {
  const { status, body } = await graphFetch(`${graphBase()}/${encodeURIComponent(input.phoneNumberId)}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${input.accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: input.to,
      type: "text",
      text: { preview_url: false, body: input.body },
    }),
  });

  const parsed = body as { messages?: { id?: string }[] } | null;
  const id = parsed?.messages?.[0]?.id;
  if (status >= 200 && status < 300 && id) return { messageId: id, mode: "live" };
  throw classifyGraphError(status, body as GraphError | null);
}

/**
 * Checks that a phone number id and token work by reading the number's profile.
 * Always a real call; use getWhatsAppProvider().verifyCredentials to respect the configured mode.
 */
export async function verifyCredentials(phoneNumberId: string, accessToken: string): Promise<VerifiedNumber> {
  const { status, body } = await graphFetch(
    `${graphBase()}/${encodeURIComponent(phoneNumberId)}?fields=display_phone_number,verified_name`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
  );
  if (status >= 200 && status < 300) {
    const b = body as { display_phone_number?: string; verified_name?: string } | null;
    return { displayPhoneNumber: b?.display_phone_number ?? null, verifiedName: b?.verified_name ?? null };
  }
  throw classifyGraphError(status, body as GraphError | null);
}

export const mockWhatsAppProvider: WhatsAppProvider = {
  mode: "mock",
  async sendText(input) {
    // Never log the number or the text, even in mock mode: a mock run against real contacts
    // would otherwise put patient messages in the server log.
    console.info(`[whatsapp:mock] would send a ${input.body.length}-character message to ...${input.to.slice(-4)}`);
    return { messageId: `${MOCK_ID_PREFIX}${randomUUID()}`, mode: "mock" };
  },
  async verifyCredentials() { return { displayPhoneNumber: null, verifiedName: null }; },
};

export const liveWhatsAppProvider: WhatsAppProvider = {
  mode: "live",
  sendText: liveSendText,
  verifyCredentials,
};

export const getWhatsAppProvider = (): WhatsAppProvider => (mode() === "live" ? liveWhatsAppProvider : mockWhatsAppProvider);

/** Sends through whichever provider WHATSAPP_MODE selects. */
export const sendTextMessage = (input: SendTextInput) => getWhatsAppProvider().sendText(input);

export const whatsappMode = mode;
