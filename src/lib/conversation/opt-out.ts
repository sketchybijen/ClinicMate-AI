/**
 * A patient asking us to stop messaging them. Matched on the WHOLE message so ordinary sentences
 * ("please don't stop the appointment", "can you stop by tomorrow") never opt anyone out, and
 * "cancel" is deliberately NOT a keyword (patients use it for appointments).
 */
const STOP_KEYWORDS = new Set(["stop", "stop all", "stopall", "unsubscribe", "opt out", "optout", "opt-out"]);

export function isStopRequest(body: string): boolean {
  const normalised = body.toLowerCase().replace(/[^a-z\s-]/g, "").replace(/\s+/g, " ").trim();
  return STOP_KEYWORDS.has(normalised);
}
