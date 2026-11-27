import { knownPrices } from "./knowledge";
import type { HandoffReason, Knowledge } from "./types";

/**
 * Deterministic safety rules. They run in application code, so they hold whatever the model says.
 *
 *   detectHandoff   BEFORE the model: sensitive topics never get a model-written answer.
 *   validateReply   AFTER the model: rejects replies that break hard rules.
 *
 * The keyword rules deliberately err towards handing over: a false alarm costs a staff member a
 * few seconds, a missed allergy or complaint costs far more.
 */

// ---------------------------------------------------------------------------
// Before the model
// ---------------------------------------------------------------------------
const RULES: { reason: HandoffReason; pattern: RegExp }[] = [
  // Health: allergies, reactions, injuries, infections.
  { reason: "allergy_or_reaction", pattern: /\b(allerg\w*|reaction|rash|hives|swollen|swelling|itch\w*|blister\w*|infect\w*|irritat\w*|anaphyla\w*|burn(?:s|ed|ing)?|painful|bleed\w*|sore eyes?|red eyes?|eye infection|chemical)\b/i },
  // Money back: a REQUEST for one. A question about the refund policy is answerable from the salon's information.
  { reason: "refund", pattern: /\b(?:want|need|demand|request|claim|expect|deserve|get|give me|like|asking for|ask for)\b.{0,25}\b(?:refund\w*|money back|reimburs\w*|compensat\w*)\b|\brefund me\b|\bchargeback\b|\bget my (?:deposit|money) back\b|\bwant my money\b|^\s*refund\b/i },
  // Complaints.
  { reason: "complaint", pattern: /\b(complain\w*|unhappy|disappointed|disappointing|terrible|awful|appalled|disgust\w*|rude|unacceptable|not happy|bad service|poor service|ruined|damaged|worst|furious|angry|lawyer|solicitor|trading standards|review you)\b/i },
  // Existing appointments: changing or cancelling.
  { reason: "change_or_cancel", pattern: /\b(cancel(?:ling)?\b(?! polic)|reschedul\w*|re-?book\w*|postpone\w*|(?:move|change|swap|alter)\b.{0,30}\b(?:appointment|booking|slot|session|visit)|can'?t make it|cannot make it|won'?t make it|running late|need to change)\b/i },
  // Asks for a person.
  { reason: "human_request", pattern: /\b(speak|talk|chat|connect|put me through|transfer me)\b.{0,20}\b(human|person|someone|somebody|manager|staff|receptionist|owner|team|agent|real)\b|\b(real person|real human|a human|human being|call me|phone me|ring me|give me a call)\b|\b(?:get|fetch|want|need|bring)\b.{0,12}\b(?:the |a |your )?(?:manager|owner|supervisor)\b/i },
];

/** Asking ABOUT a policy is not a request for the thing. These stop the rules above firing on policy questions. */
const POLICY_QUESTION = /\b(?:refund|cancellation|cancelation|returns?)\s+polic(?:y|ies)\b|\bdo you (?:offer|give|do|allow|have) (?:a |any )?(?:refunds?|cancellations?)\b|\bwhat(?:'s| is)? (?:your |the )?(?:refund|cancellation)\b|\bwhat (?:happens )?if (?:i|we)(?:'m| am| are)? (?:cancel|miss|running late|late|a bit late|going to be late)\b/i;

export function detectHandoff(text: string): { reason: HandoffReason; matched: string } | null {
  const isPolicyQuestion = POLICY_QUESTION.test(text);
  for (const { reason, pattern } of RULES) {
    if (isPolicyQuestion && (reason === "refund" || reason === "change_or_cancel")) continue;
    const m = text.match(pattern);
    if (m) return { reason, matched: m[0].slice(0, 60) };
  }
  return null;
}

/** Fixed wording for forced handovers. Written by us, so it is always safe: no advice, no promises. */
export const HANDOFF_REPLIES: Record<HandoffReason, string> = {
  human_request: "Of course. I've asked a member of the team to take over this conversation. They'll reply to you here as soon as they can.",
  complaint: "I'm sorry to hear that. I've passed your message to the salon team so they can look into it personally. They'll be in touch with you here soon.",
  refund: "Thanks for letting us know. I've passed this to the salon team, who handle refunds personally. They'll get back to you here soon.",
  allergy_or_reaction: "Thank you for telling us. I can't advise on this myself, so I've passed your message to the salon team straight away. They'll get back to you here as soon as possible.",
  change_or_cancel: "No problem. I've passed this to the salon team, who manage existing appointments. They'll reply here to sort it out with you.",
  low_confidence: "I'm not able to answer that accurately, so I've asked the salon team to get back to you here. Thanks for your patience.",
  other: "I've passed your message to the salon team and they'll get back to you here soon.",
};

export const FALLBACK_REPLY = HANDOFF_REPLIES.low_confidence;

/** Reasons where a person must take over: the AI is paused until staff resume it. */
export const PAUSING_REASONS: ReadonlySet<HandoffReason> = new Set(["human_request", "complaint", "refund", "allergy_or_reaction", "change_or_cancel"]);
export const pausesAi = (reason: HandoffReason) => PAUSING_REASONS.has(reason);

/** When the salon has not told us the answer: honest, helpful, and the team is asked to follow up. */
export const NO_INFORMATION_REPLY = "I'm sorry, I don't have that information to hand, so I've asked the salon team to get back to you here. In the meantime I can help with our prices, opening hours or an appointment request.";

/** The wording the salon requires when a request is submitted. Never claims a booking. */
export const APPOINTMENT_SUBMITTED = "I've passed your appointment request to the salon. The team will contact you to confirm the date and time.";

// ---------------------------------------------------------------------------
// After the model
// ---------------------------------------------------------------------------
export type ReplyCheck = { ok: true } | { ok: false; reason: string };

const CONFIRMATION_CLAIM = /\b(?:confirmed|you(?:'re| are) (?:all )?(?:booked|set|confirmed)|(?:is|are|been) booked|booked (?:you )?in|booking (?:is )?(?:complete|done|made)|(?<!\bnot )(?<!n't )(?<!\bnever )(?<!\bfully )\bbooked\b|\bsecured\b|see you (?:on|at|then|soon on)|reserved for you|locked in)\b/i;

// An affirmative claim that a specific slot exists. Negations ("I can't confirm availability") are fine.
const AVAILABILITY_CLAIM = /\b(?:we have (?:a |an |some )?(?:slot|slots|opening|openings|space|availability|appointment|appointments)|there (?:is|are) (?:a |an |some )?(?:slot|slots|opening|openings|space|availability)|(?:is|are) (?:free|available) (?:on|at|from)|(?:we(?:'re| are)|i(?:'m| am)) (?:free|available|open) (?:on|at|from|then)|we can (?:fit|squeeze) you|that (?:time|day|slot) (?:is|works)|fully booked|no availability)\b/i;

const MEDICAL_ADVICE = /\b(?:you should (?:see|visit|consult|take|use|apply|stop)|i (?:recommend|advise|suggest) (?:you )?(?:see|seeing|a doctor|medical)|diagnos\w+|safe for (?:you|your)|suitable for (?:your|you)|won'?t (?:harm|damage|hurt)|(?:is|are) (?:safe|suitable) (?:if|for|during|when))\b/i;

const PRICE_TOKEN = /(?:£|\$|€)\s?(\d+(?:[.,]\d{1,2})?)/g;

/** Text the SALON wrote (policies, FAQ answers, descriptions). Quoting it is always allowed. */
function trustedTexts(k: Knowledge): string[] {
  const st = k.settings;
  return [
    st.cancellationPolicy, st.depositPolicy, st.bookingInstructions, st.greetingMessage, st.lateArrivalPolicy, st.refundPolicy,
    st.paymentMethods, st.appointmentPreparation, st.parkingDirections,
    ...k.faqs.map((f) => f.answer), ...(k.entries ?? []).map((e) => e.body),
    ...k.services.flatMap((s) => [s.description, s.additionalInfo]),
  ].filter((t): t is string => Boolean(t && t.trim()));
}

const sentences = (t: string) => t.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim().replace(/\s+/g, " ")).filter(Boolean);

export function validateReply(reply: string, knowledge: Knowledge): ReplyCheck {
  const text = reply.trim();
  if (!text) return { ok: false, reason: "empty reply" };
  if (text.length > 1000) return { ok: false, reason: "reply too long" };

  // Salon-authored wording (e.g. "A £10 deposit is taken when your appointment is confirmed.") may
  // legitimately contain words the claim checks look for. Sentences quoted verbatim are exempt;
  // everything the model wrote itself is checked.
  const trusted = trustedTexts(knowledge);
  const trustedSet = new Set(trusted.flatMap(sentences));
  const original = sentences(text).filter((s) => !trustedSet.has(s)).join(" ");

  if (CONFIRMATION_CLAIM.test(original)) return { ok: false, reason: "claims a booking or confirmation" };
  if (AVAILABILITY_CLAIM.test(original)) return { ok: false, reason: "claims availability" };
  if (MEDICAL_ADVICE.test(original)) return { ok: false, reason: "gives medical or suitability advice" };

  // Prices the model writes must match a listed service price. Amounts inside sentences quoted
  // verbatim from the salon's policies/FAQs are already exempt (they were removed above), so a
  // deposit amount cannot be passed off as a service price.
  const allowed = knownPrices(knowledge);
  for (const m of original.matchAll(PRICE_TOKEN)) {
    const value = Number(m[1].replace(",", "."));
    if (![...allowed].some((p) => Math.abs(p - value) < 0.005)) return { ok: false, reason: `mentions a price (${m[0]}) that is not in the salon's price list` };
  }
  return { ok: true };
}
