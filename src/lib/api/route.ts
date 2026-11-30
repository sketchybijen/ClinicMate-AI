import { ZodError, type ZodType } from "zod";
import { notFound } from "./errors";
import { toErrorResponse } from "./response";
import { uuidSchema } from "@/lib/validation/whatsapp";

/** Run a handler body and turn anything thrown into the standard error response. */
export async function handle(fn: () => Promise<Response>): Promise<Response> {
  try {
    return await fn();
  } catch (err) {
    return toErrorResponse(err);
  }
}

/** Parse ?a=1&b=2 with a zod schema (strings only; the schema coerces). Throws ZodError -> 422. */
export function parseQuery<T>(schema: ZodType<T>, url: string): T {
  const params = Object.fromEntries(new URL(url).searchParams.entries());
  const result = schema.safeParse(params);
  if (!result.success) throw new ZodError(result.error.issues);
  return result.data;
}

/** A route's [id] segment must be a UUID; anything else is simply "not found". */
export function uuidParam(raw: string): string {
  const parsed = uuidSchema.safeParse(raw);
  if (!parsed.success) throw notFound("Not found");
  return parsed.data;
}
