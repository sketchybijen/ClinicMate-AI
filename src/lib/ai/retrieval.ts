/**
 * Query understanding for knowledge retrieval: tokenising, synonyms, and conversational context.
 *
 * Patients do not use the practice's words ("scale and polish" for "hygienist", "drop in" for "walk-in",
 * "bleaching" for "whitening"). Every word is mapped to a canonical form through a synonym table, and the same
 * mapping is applied to the practice's own text and to the practice's "also known as" keywords, so
 * different wordings meet in the middle. The result feeds two consumers:
 *   - the PostgreSQL full-text search (search_knowledge), as an OR of stems and synonyms, and
 *   - the in-app ranking used by the offline mock engine and by draft previews.
 * No vector database or extra infrastructure is involved.
 */

// Words that carry no meaning for matching.
const STOP = new Set([
  "the", "and", "you", "your", "are", "for", "can", "have", "has", "with", "that", "this", "these", "those", "what", "when", "where", "how", "does", "did",
  "any", "there", "not", "yes", "please", "would", "could", "like", "want", "get", "its", "our", "from", "about", "some", "just", "also", "all", "was", "were",
  "will", "need", "know", "see", "let", "off", "per", "too", "out", "more", "than", "then", "them", "they", "their", "who", "why", "which", "hello", "hey",
  "thanks", "thank", "okay", "but", "can't", "cant", "ive", "i've", "its", "may", "might", "should", "had", "him", "her", "his", "she", "ask", "tell", "say",
  "much", "many", "one", "ones", "into", "over", "very", "really", "still", "even", "ever", "back", "going", "doing", "offer", "offers",
  "me", "my", "we", "us", "is", "do", "to", "of", "in", "on", "at", "if", "as", "so", "an", "be", "am", "by", "or", "no", "it", "he", "up",
]);

/** Multi-word phrases that mean one thing. Replaced before tokenising so they behave as a single word. */
const PHRASES: [RegExp, string][] = [
  [/\bcheck[- ]?ups?\b/g, "checkup"], [/\bx[- ]?rays?\b/g, "xray"], [/\broot[- ]?canals?\b/g, "rootcanal"], [/\bscale and (?:polish|clean)\b/g, "hygiene"],
  [/\bwalk[- ]?ins?\b/g, "walkin"], [/\bdrop[- ]?ins?\b/g, "dropin"], [/\bcar[- ]park\b/g, "carpark"],
  [/\bbooking fees?\b/g, "deposit"], [/\bpay (?:up ?front|in advance)\b/g, "deposit"], [/\bwisdom teeth\b/g, "extraction"], [/\bstep[- ]free\b/g, "access"],
  [/\bspecial offers?\b/g, "promotion"], [/\b(?:any|some|current|latest) offers\b|\bwhat offers\b/g, "promotion"],
  [/\bturn(?:ing)? up\b/g, "walkin"], [/\bwithout (?:an? )?(?:appointment|booking)\b/g, "walkin"], [/\bno appointment\b/g, "walkin"],
];

/**
 * Synonym groups. The FIRST word is the canonical form. Keep groups small and unambiguous: a word
 * should appear in only one group.
 */
const GROUPS: string[][] = [
  ["checkup", "checkups", "exam", "exams", "examination", "examinations", "inspection", "screening", "review", "recall"],
  ["hygiene", "hygienist", "hygienists", "clean", "cleaned", "cleaning", "cleans", "polish", "polishing", "scale", "scaling", "descale"],
  ["whitening", "whiten", "whitened", "bleaching", "bleach", "brighten", "brightening", "whiter"],
  ["filling", "fillings", "filled", "composite", "amalgam"],
  ["crown", "crowns", "cap", "caps", "bridge", "bridges"],
  ["rootcanal", "endodontic", "endodontics", "rct"],
  ["extraction", "extractions", "extract", "extracted", "removal"],
  ["implant", "implants"],
  ["veneer", "veneers"],
  ["aligner", "aligners", "invisalign", "brace", "braces", "orthodontic", "orthodontics", "straighten", "straightening", "straighter"],
  ["emergency", "emergencies", "urgent"],
  ["xray", "xrays", "radiograph", "radiographs"],
  ["consultation", "consultations", "consult", "assessment"],
  ["access", "accessible", "wheelchair", "ramp", "lift", "disabled", "disability"],
  ["nervous", "anxious", "anxiety", "phobia", "scared", "afraid", "sedation"],
  ["child", "children", "kid", "kids", "paediatric", "pediatric", "baby", "toddler"],
  ["walkin", "walkins", "walk", "ins", "drop", "dropin", "dropins", "unbooked", "spontaneous"],
  ["price", "prices", "cost", "costs", "charge", "charges", "fee", "fees", "rate", "rates", "pricing", "pricelist", "much", "expensive", "cheap", "afford"],
  ["hours", "hour", "open", "opening", "opens", "close", "closing", "closes", "closed", "times", "timetable", "weekend", "weekends", "sunday", "saturday"],
  ["location", "locate", "located", "where", "address", "find", "directions", "postcode", "map", "street", "area", "nearby"],
  ["parking", "park", "parks", "carpark", "car"],
  ["payment", "pay", "payments", "paying", "card", "cards", "cash", "contactless", "visa", "mastercard", "amex", "apple", "bank", "transfer"],
  ["finance", "financing", "instalment", "instalments", "installment", "installments"],
  ["deposit", "deposits", "upfront", "prepay", "holding"],
  ["cancel", "cancellation", "cancellations", "cancelling", "notice"],
  ["late", "lateness", "delayed", "delay", "tardy", "behind"],
  ["refund", "refunds", "reimburse", "reimbursement"],
  ["prepare", "preparation", "prep", "preparing", "before", "bring", "wear", "arrive", "beforehand"],
  ["promotion", "promotions", "promo", "promos", "deal", "deals", "discount", "discounts", "special", "specials", "voucher", "vouchers", "sale", "student", "loyalty"],
  ["booking", "book", "books", "appointment", "appointments", "reserve", "reservation", "slot", "slots", "schedule"],
];

const CANON = new Map<string, string>();
for (const g of GROUPS) for (const w of g) CANON.set(w, g[0]);

/** Group representatives for topics that are about the PRACTICE, not about one service. Excluded when matching services. */
export const TOPIC_WORDS = new Set(["price", "hours", "location", "parking", "payment", "deposit", "cancel", "late", "refund", "prepare", "promotion", "walkin", "booking"]);

const stem = (w: string) => (w.length > 4 && w.endsWith("ies") ? `${w.slice(0, -3)}y` : w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);

/** Lower-case words with punctuation removed and hyphens split ("walk-ins" -> walk, ins). */
export function words(text: string): string[] {
  let t = text.toLowerCase().replace(/[£$€]/g, " ").replace(/['’]/g, "");
  for (const [pattern, replacement] of PHRASES) t = t.replace(pattern, ` ${replacement} `);
  return t.split(/[^a-z0-9]+/).filter((w) => w.length >= 2);
}

/** One canonical token per meaningful word. Different wordings of the same idea share a token. */
export function canonicalTokens(text: string): string[] {
  const out: string[] = [];
  for (const raw of words(text)) {
    if (STOP.has(raw) && !CANON.has(raw)) continue;
    const c = CANON.get(raw) ?? CANON.get(stem(raw)) ?? stem(raw);
    if (c.length >= 2 && !out.includes(c)) out.push(c);
  }
  return out;
}

/** Every synonym of a canonical token, for expanding a query. */
function groupOf(canon: string): string[] {
  return GROUPS.find((g) => g[0] === canon) ?? [canon];
}

/**
 * Search terms for the database: the canonical tokens of the patient's current message AND their
 * recent messages (so a follow-up like "what about the hygienist?" still carries "price" from before),
 * each expanded to all its synonyms. Lower-case letters and digits only.
 */
export function retrievalTerms(history: { role: "user" | "assistant"; content: string }[], message: string, maxTerms = 40): string[] {
  const recentUser = history.filter((m) => m.role === "user").slice(-3).map((m) => m.content);
  const terms = new Set<string>();
  for (const text of [message, ...recentUser]) {
    for (const c of canonicalTokens(text)) for (const w of groupOf(c)) if (/^[a-z0-9]{2,30}$/.test(w)) terms.add(w);
  }
  return [...terms].slice(0, maxTerms);
}

export interface Rankable { id: string; name: string; keywords?: string | null; category?: string | null; extra?: string | null }

/**
 * In-app ranking over a small set of records, using the same canonical tokens as the database
 * search. Name and the owner's keywords count more than description text. Returns records with a
 * positive score, best first.
 */
export function rank<T extends Rankable>(items: T[], query: string, exclude: Set<string> = new Set()): { item: T; score: number; shared: string[] }[] {
  const q = canonicalTokens(query).filter((t) => !exclude.has(t));
  if (!q.length) return [];
  const out: { item: T; score: number; shared: string[] }[] = [];
  for (const item of items) {
    const strong = new Set(canonicalTokens(`${item.name} ${item.keywords ?? ""}`));
    const medium = new Set(canonicalTokens(item.category ?? ""));
    const weak = new Set(canonicalTokens(item.extra ?? ""));
    let score = 0;
    const shared: string[] = [];
    for (const t of q) {
      if (strong.has(t)) { score += 3; shared.push(t); }
      else if (medium.has(t)) { score += 1.5; shared.push(t); }
      else if (weak.has(t)) { score += 1; shared.push(t); }
    }
    if (score > 0) out.push({ item, score, shared });
  }
  return out.sort((a, b) => b.score - a.score);
}

/** The intent words present in a message, as canonical topic tokens. */
export function topics(text: string): Set<string> {
  return new Set(canonicalTokens(text).filter((t) => TOPIC_WORDS.has(t)));
}

const REFERENCE = /\b(those|that|these|this|them|it|the same|that one|those ones)\b/i;
/** "How much are those?", "Do you offer that?": the patient is pointing at something said earlier. */
export const refersToEarlier = (text: string) => REFERENCE.test(text);
