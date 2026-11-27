/**
 * Confirms a UK postcode exists using postcodes.io (free, no API key, Ordnance Survey / ONS data).
 * Only the postcode is sent, never the rest of the address or any customer data.
 *
 * Fails OPEN: if the service is slow or unreachable we accept the (already format-checked)
 * postcode instead of blocking onboarding. Only a definite "does not exist" answer rejects.
 * This verifies the postcode, not the street or building; that needs a paid address
 * lookup service (e.g. getAddress.io, Ideal Postcodes) and is not part of the MVP.
 */
export type PostcodeCheck = "exists" | "not_found" | "unavailable";

export async function checkPostcodeExists(postcode: string, timeoutMs = 3000): Promise<PostcodeCheck> {
  try {
    const res = await fetch(`https://api.postcodes.io/postcodes/${encodeURIComponent(postcode)}/validate`, {
      signal: AbortSignal.timeout(timeoutMs),
      cache: "no-store",
    });
    if (!res.ok) return "unavailable";
    const body = (await res.json()) as { result?: unknown };
    if (typeof body.result !== "boolean") return "unavailable";
    return body.result ? "exists" : "not_found";
  } catch {
    return "unavailable";
  }
}
