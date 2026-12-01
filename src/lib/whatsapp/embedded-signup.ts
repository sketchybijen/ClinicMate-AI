import { randomInt } from "node:crypto";
import { WhatsAppSendError, classifyGraphError, graphBase, graphFetch, verifyCredentials, whatsappMode } from "./client";

/**
 * Server side of Meta's "Embedded Signup": the practice owner clicks a button, completes Meta's
 * pop-up, and the browser hands us a one-time code plus the ids of the number they picked.
 *
 * STATUS: written from Meta's documented flow and tested against a FAKED Meta only. It has
 * never been run against the real service (that needs a Meta app approved as a Tech Provider).
 *
 * Trust model: the phone number id and WABA id arrive from the browser and are NOT trusted.
 * The access token we obtain from the code is what proves access: we immediately read the
 * number's profile with that token, so a user cannot claim a number their login cannot reach.
 */
export interface EmbeddedSignupConfig { appId: string; configId: string; appSecret: string; solutionId: string | null }

/** Returns the config only when one-click connect is fully set up AND we are in live mode. */
export function embeddedSignupConfig(): EmbeddedSignupConfig | null {
  const appId = process.env.NEXT_PUBLIC_META_APP_ID;
  const configId = process.env.NEXT_PUBLIC_META_CONFIG_ID;
  const appSecret = process.env.WHATSAPP_APP_SECRET;
  if (!appId || !configId || !appSecret || whatsappMode() !== "live") return null;
  return { appId, configId, appSecret, solutionId: process.env.NEXT_PUBLIC_META_SOLUTION_ID || null };
}

export class EmbeddedSignupError extends Error {
  constructor(message: string, public readonly step: "exchange" | "verify" | "subscribe", public readonly retryable: boolean) {
    super(message);
    this.name = "EmbeddedSignupError";
  }
}

export interface EmbeddedSignupInput { code: string; phoneNumberId: string; wabaId: string }

export interface EmbeddedSignupResult {
  accessToken: string;
  displayPhoneNumber: string | null;
  verifiedName: string | null;
  /** Two-step-verification PIN we set while registering the number (stored encrypted by the caller). */
  registrationPin: string;
  /** Set when a non-fatal step did not go cleanly; shown to staff. */
  note: string | null;
}

const newPin = () => String(randomInt(0, 1_000_000)).padStart(6, "0");

const asError = (err: unknown, step: EmbeddedSignupError["step"]) =>
  err instanceof WhatsAppSendError
    ? new EmbeddedSignupError(err.message, step, err.retryable)
    : new EmbeddedSignupError("Could not reach Meta. Please try again.", step, true);

export async function completeEmbeddedSignup(input: EmbeddedSignupInput, config: EmbeddedSignupConfig): Promise<EmbeddedSignupResult> {
  const base = graphBase();

  // 1. Exchange the one-time code for a business access token.
  let accessToken: string;
  try {
    const qs = new URLSearchParams({ client_id: config.appId, client_secret: config.appSecret, code: input.code });
    const { status, body } = await graphFetch(`${base}/oauth/access_token?${qs}`, { method: "GET" });
    const token = (body as { access_token?: string } | null)?.access_token;
    if (status < 200 || status >= 300 || !token) throw classifyGraphError(status, body as never);
    accessToken = token;
  } catch (err) {
    throw asError(err, "exchange");
  }

  // 2. Prove the token can reach the number the browser claimed. Rejects spoofed ids.
  let profile;
  try {
    profile = await verifyCredentials(input.phoneNumberId, accessToken);
  } catch (err) {
    throw asError(err, "verify");
  }

  // 3. Subscribe our app to the customer's WhatsApp Business Account so their messages
  //    reach our webhook. Without this the number would connect but stay silent.
  try {
    const { status, body } = await graphFetch(`${base}/${encodeURIComponent(input.wabaId)}/subscribed_apps`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    const success = (body as { success?: boolean } | null)?.success;
    if (status < 200 || status >= 300 || success === false) throw classifyGraphError(status, body as never);
  } catch (err) {
    throw asError(err, "subscribe");
  }

  // 4. Register the number with the Cloud API. Best effort: a number that is already registered
  //    can reject this, and the connection is still usable, so a failure is recorded as a note.
  const registrationPin = newPin();
  let note: string | null = null;
  try {
    const { status, body } = await graphFetch(`${base}/${encodeURIComponent(input.phoneNumberId)}/register`, {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", pin: registrationPin }),
    });
    if (status < 200 || status >= 300) throw classifyGraphError(status, body as never);
  } catch (err) {
    note = `Number registration step did not complete: ${err instanceof Error ? err.message : "unknown error"}`;
  }

  return { accessToken, displayPhoneNumber: profile.displayPhoneNumber, verifiedName: profile.verifiedName, registrationPin, note };
}
