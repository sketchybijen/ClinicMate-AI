import { parsePhoneNumberFromString } from "libphonenumber-js/max";

/**
 * UK-specific validation helpers (pure functions, no I/O).
 * Postcode existence checks that call out to the network live in lib/address/postcode.ts.
 */

// Royal Mail format (outward + inward code) plus the special GIR 0AA.
const POSTCODE_RE = /^(GIR ?0AA|[A-PR-UWYZ]([0-9]{1,2}|([A-HK-Y][0-9]([0-9ABEHMNPRV-Y])?)|[0-9][A-HJKPS-UW]) ?[0-9][ABD-HJLNP-UW-Z]{2})$/i;

/** Returns the postcode as "SW1A 1AA" (upper case, single space) or null when the format is invalid. */
export function normalizeUkPostcode(input: string): string | null {
  const compact = input.trim().replace(/\s+/g, "").toUpperCase();
  if (!POSTCODE_RE.test(compact)) return null;
  return `${compact.slice(0, -3)} ${compact.slice(-3)}`;
}

const ALLOWED_TYPES = new Set(["FIXED_LINE", "MOBILE", "FIXED_LINE_OR_MOBILE"]);

/**
 * Accepts UK landline and mobile numbers in any common spelling ("020 7946 0958",
 * "07912 345678", "+44 7912 345678", "0044 20 7946 0958") and returns E.164 (+442079460958).
 * Rejects non-UK numbers, premium-rate/shared-cost lines, and Channel Islands / Isle of Man numbers.
 */
export function normalizeUkPhone(input: string): string | null {
  const parsed = parsePhoneNumberFromString(input.trim(), "GB");
  if (!parsed || !parsed.isValid() || parsed.country !== "GB") return null;
  const type = parsed.getType();
  if (!type || !ALLOWED_TYPES.has(type)) return null;
  return parsed.number;
}

/** "+442079460958" -> "020 7946 0958" for display. */
export function formatUkPhone(e164: string): string {
  return parsePhoneNumberFromString(e164)?.formatNational() ?? e164;
}
