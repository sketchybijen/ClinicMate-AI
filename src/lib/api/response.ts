import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { ApiError } from "./errors";

/**
 * Consistent response envelope for every JSON API:
 *   success: { "data": ... }
 *   failure: { "error": { "code": string, "message": string, "details"?: unknown } }
 */
export function ok<T>(data: T, status = 200) {
  return NextResponse.json({ data }, { status });
}

export function fail(status: number, code: string, message: string, details?: unknown) {
  return NextResponse.json({ error: { code, message, ...(details ? { details } : {}) } }, { status });
}

/** Convert anything thrown by a handler into the standard error response. */
export function toErrorResponse(err: unknown) {
  if (err instanceof ApiError) return fail(err.status, err.code, err.message, err.details);
  if (err instanceof ZodError) {
    return fail(422, "validation_error", "Invalid input", err.issues.map((i) => ({ path: i.path.join("."), message: i.message })));
  }
  // Unexpected: log server-side, never leak internals to the client.
  console.error("[api] unhandled error", err);
  return fail(500, "internal_error", "Something went wrong");
}

/** Parse a JSON body, turning malformed JSON into a 400 rather than a 500. */
export async function readJson(req: Request): Promise<unknown> {
  try {
    return await req.json();
  } catch {
    throw new ApiError(400, "invalid_json", "Request body must be valid JSON");
  }
}
