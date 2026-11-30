/**
 * Duplicate detection for patients: practice-scoped, explainable, and conservative.
 *
 * Given an INCOMING record (a staff member typing a new patient, a CSV row, a PMS sync record) and
 * the EXISTING patients of the same practice, decide:
 *
 *   certain    safe to treat as the same person: link to the existing record (blanks are filled,
 *              nothing is overwritten)
 *   uncertain  could be the same person: a human decides (review queue / confirmation)
 *   none       a different person: create a new record
 *
 * Wrong merges are worse than duplicates, so the rules lean towards "uncertain". Things that are
 * NOT enough on their own to be "certain": a shared phone number (families share them), a shared
 * email, or a similar name. A conflicting date of birth always blocks "certain".
 *
 * Pure functions: the database lookups live in intake.ts.
 */
import { editDistance, nameKey, normaliseEmail, normaliseName, normalisePhone } from "./normalise";

export interface IncomingPatient {
  firstName?: string | null;
  lastName?: string | null;
  /** ISO date YYYY-MM-DD */
  dateOfBirth?: string | null;
  mobile?: string | null;
  phone?: string | null;
  email?: string | null;
  externalSystem?: string | null;
  externalId?: string | null;
}

export interface ExistingPatient {
  id: string;
  firstName: string | null;
  lastName: string | null;
  /** Display/profile name (e.g. WhatsApp profile name) used only when no structured name exists */
  name?: string | null;
  dateOfBirth: string | null;
  waId: string | null;
  status: string;
  /** Normalised phone digits and lower-case emails */
  phones: string[];
  emails: string[];
  externalIds: { system: string; externalId: string }[];
}

export type MatchTier = "certain" | "uncertain" | "none";

export interface MatchResult {
  tier: MatchTier;
  /** 0-100, for ordering candidates and showing staff how strong the match is */
  score: number;
  /** Plain-language reasons shown to staff */
  reasons: string[];
}

type NameMatch = "exact" | "close" | "none" | "unknown";

function matchLastName(a: string | null | undefined, b: string | null | undefined): NameMatch {
  const x = nameKey(a); const y = nameKey(b);
  if (!x || !y) return "unknown";
  if (x === y) return "exact";
  if (Math.min(x.length, y.length) >= 5 && editDistance(x, y) <= 1) return "close";
  return "none";
}

function matchFirstName(a: string | null | undefined, b: string | null | undefined): NameMatch {
  const x = normaliseName(a).split(" ")[0] ?? ""; const y = normaliseName(b).split(" ")[0] ?? "";
  if (!x || !y) return "unknown";
  if (x === y) return "exact";
  if ((x.length === 1 || y.length === 1) && x[0] === y[0]) return "close";            // "J" vs "Jane"
  if (Math.min(x.length, y.length) >= 4 && editDistance(x, y) <= 1) return "close";    // typos
  return "none";
}

const incomingPhones = (i: IncomingPatient) => [i.mobile, i.phone].map(normalisePhone).filter((v): v is string => Boolean(v));

/** Compare one incoming record with one existing patient. */
export function classifyMatch(incoming: IncomingPatient, existing: ExistingPatient): MatchResult {
  const reasons: string[] = [];
  let score = 0;

  // 1. The practice system's own identifier is authoritative in both directions.
  const sys = incoming.externalSystem?.trim().toLowerCase();
  const ext = incoming.externalId?.trim();
  if (sys && ext) {
    const sameSystem = existing.externalIds.find((e) => e.system === sys);
    if (sameSystem) {
      if (sameSystem.externalId === ext) return { tier: "certain", score: 100, reasons: [`Same ${sys} record number`] };
      // A different record number in the same system means the practice system holds two records.
      return { tier: "none", score: 0, reasons: [`Different ${sys} record number`] };
    }
  }

  const lastName = matchLastName(incoming.lastName, existing.lastName ?? (existing.firstName ? null : existing.name?.split(" ").slice(1).join(" ")));
  const firstName = matchFirstName(incoming.firstName, existing.firstName ?? existing.name);

  const inPhones = incomingPhones(incoming);
  const exPhones = new Set([...existing.phones, ...(existing.waId ? [existing.waId] : [])]);
  const phoneMatch = inPhones.some((p) => exPhones.has(p));
  const inEmail = normaliseEmail(incoming.email);
  const emailMatch = Boolean(inEmail && existing.emails.includes(inEmail));

  const dobBoth = Boolean(incoming.dateOfBirth && existing.dateOfBirth);
  const dobMatch = dobBoth && incoming.dateOfBirth === existing.dateOfBirth;
  const dobConflict = dobBoth && !dobMatch;

  if (emailMatch) { score += 35; reasons.push("Same email address"); }
  if (phoneMatch) { score += 30; reasons.push("Same phone number"); }
  if (dobMatch) { score += 30; reasons.push("Same date of birth"); }
  if (lastName === "exact") { score += 20; reasons.push("Same surname"); } else if (lastName === "close") { score += 10; reasons.push("Similar surname"); }
  if (firstName === "exact") { score += 15; reasons.push("Same first name"); } else if (firstName === "close") { score += 8; reasons.push("Similar first name"); }
  if (dobConflict) { score -= 40; reasons.push("Different date of birth"); }
  score = Math.max(0, Math.min(100, score));

  const nameOk = lastName === "exact" && (firstName === "exact" || firstName === "close");
  const nameExact = lastName === "exact" && firstName === "exact";
  const anyName = lastName === "exact" || lastName === "close" || firstName === "exact";

  // 2. Certain: two independent kinds of evidence agree and nothing contradicts them.
  let certain = false;
  if (!dobConflict) {
    if (emailMatch && dobMatch && (lastName === "exact" || lastName === "close")) certain = true;     // email + DOB + surname
    else if (phoneMatch && nameOk) certain = true;                                                     // phone + full name
    else if (dobMatch && nameExact) certain = true;                                                    // DOB + full name
    else if (emailMatch && nameExact) certain = true;                                                  // email + full name
  }
  if (certain) return { tier: "certain", score: Math.max(score, 85), reasons };

  // 3. Uncertain: some real evidence, but not enough (or something is contradictory).
  const contactSignal = phoneMatch || emailMatch;
  const strongName = nameOk || nameExact;
  const uncertain =
    contactSignal ||                                         // shared phone/email: possibly family -> a person decides
    (strongName && !dobConflict) ||                          // same name, no contradicting DOB
    (dobMatch && anyName);                                   // DOB plus a similar name
  if (uncertain) return { tier: "uncertain", score: Math.max(score, 30), reasons };

  return { tier: "none", score, reasons };
}

export interface RankedCandidate extends MatchResult { patient: ExistingPatient }

export type IntakeDecision =
  | { action: "create" }
  | { action: "link"; patientId: string; match: RankedCandidate }
  | { action: "review"; candidates: RankedCandidate[] };

/**
 * Decide what to do with an incoming record given every existing patient that might be the same
 * person. Exactly one certain match links; several certain matches, or any uncertain match, go to a
 * person. Archived patients are still candidates (so a returning patient is not duplicated); the
 * caller decides how to present them.
 */
export function decideIntake(incoming: IncomingPatient, existing: ExistingPatient[]): IntakeDecision {
  const ranked = existing
    .map((patient) => ({ patient, ...classifyMatch(incoming, patient) }))
    .filter((r) => r.tier !== "none")
    .sort((a, b) => b.score - a.score);

  const certain = ranked.filter((r) => r.tier === "certain");
  // The practice system's own record number is authoritative: link even if weaker candidates exist.
  if (certain.length === 1 && certain[0].score === 100) return { action: "link", patientId: certain[0].patient.id, match: certain[0] };
  // Otherwise link only when nothing else is plausible; a second candidate means a person decides.
  if (certain.length === 1 && ranked.length === 1) return { action: "link", patientId: certain[0].patient.id, match: certain[0] };
  if (certain.length === 1) return { action: "review", candidates: ranked };
  if (ranked.length === 0) return { action: "create" };
  return { action: "review", candidates: ranked };
}
