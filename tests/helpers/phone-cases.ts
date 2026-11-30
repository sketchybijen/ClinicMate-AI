/**
 * One table of phone-number inputs and their normalised form (digits with country code, no '+').
 * Used by BOTH the SQL function normalise_phone() (tests/db/crm.test.ts) and its TypeScript twin
 * (tests/unit/patient-matching.test.ts), so the two cannot drift apart.
 */
export const PHONE_CASES: [input: string, expected: string | null][] = [
  ["07912 345678", "447912345678"],
  ["07912345678", "447912345678"],
  ["+44 7912 345678", "447912345678"],
  ["+44 (0)7912 345678", "447912345678"],
  ["0044 7912 345678", "447912345678"],
  ["447912345678", "447912345678"],
  ["020 7946 0958", "442079460958"],
  ["+1 202 555 0123", "12025550123"],
  ["(020) 7946-0958", "442079460958"],
  ["  ", null],
  ["", null],
  ["abc", null],
];
