import { tooManyRequests } from "./errors";

/**
 * Small in-memory rate limiter for endpoints that cost money (the live AI test).
 * LIMITATION: state lives in one server instance, so on serverless hosting the effective limit is
 * per instance, not global. It stops accidental loops and casual abuse; a shared store (for example
 * a database table) would be needed for a hard guarantee. Phase 6 plans proper rate limiting.
 */
const buckets = new Map<string, number[]>();

export function rateLimit(key: string, limit: number, windowMs: number, now: number = Date.now()) {
  const recent = (buckets.get(key) ?? []).filter((t) => now - t < windowMs);
  if (recent.length >= limit) {
    buckets.set(key, recent);
    throw tooManyRequests(`You're testing very quickly. Please wait a moment and try again.`);
  }
  recent.push(now);
  buckets.set(key, recent);
  // Keep the map from growing without bound.
  if (buckets.size > 5000) for (const [k, v] of buckets) if (v.every((t) => now - t >= windowMs)) buckets.delete(k);
}

export const _resetRateLimits = () => buckets.clear();
