import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Verifies Meta's X-Hub-Signature-256 header: "sha256=" + HMAC-SHA256(rawBody, appSecret).
 *
 * The HMAC must be computed over the RAW request body bytes exactly as received, so the
 * route reads req.text() before any JSON parsing. Comparison is constant-time.
 */
export function verifyWebhookSignature(rawBody: string, header: string | null, appSecret: string): boolean {
  if (!header || !appSecret || !header.startsWith("sha256=")) return false;
  const expected = createHmac("sha256", appSecret).update(rawBody, "utf8").digest();
  const given = Buffer.from(header.slice("sha256=".length), "hex");
  // timingSafeEqual throws on length mismatch, so check first (also rejects malformed hex).
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Computes a valid signature. Used by tests and the local simulator script. */
export function signWebhookBody(rawBody: string, appSecret: string): string {
  return "sha256=" + createHmac("sha256", appSecret).update(rawBody, "utf8").digest("hex");
}

/** Constant-time string comparison for shared secrets (verify token, cron secret). */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}
