import { knownPrices } from "./knowledge";
import type { HandoffReason, Knowledge } from "./types";

/**
 * Deterministic safety rules. They run in application code, so they hold whatever the model says.
 *
 *   detectHandoff   BEFORE the model: clinical, urgent and sensitive topics never get a model-written answer.
 *   validateReply   AFTER the model: rejects replies that break hard rules.
 *
 * The assistant is ADMINISTRATIVE only. It never diagnoses, recommends or discourages treatment, or gives
 * clinical advice. The keyword rules deliberately err towards handing over: a false alarm costs a staff
 * member a few seconds, a missed clinical or urgent concern costs far more.
 *
 * The wording below is a safety-relevant clinical-governance decision. The practice's clinical lead must
 * review HANDOFF_REPLIES (especially urgent_clinical) before any live patient use.
 */

// ---------------------------------------------------------------------------
// Before the model
// ---------------------------------------------------------------------------
const MOUTH_AREA = "(?:tooth|teeth|jaw|gum|gums|mouth|face)";

const URGENT_PATTERNS = [
  // swelling of the face, jaw, neck, eye, throat or tongue
  String.raw`\b(?:swollen|swelling|swells?)\b.{0,40}\b(?:face|facial|jaw|neck|eyes?|throat|tongue|cheek|lip|mouth)\b`,
  String.raw`\b(?:face|facial|jaw|neck|eyes?|throat|tongue|cheek|lip|mouth)\b.{0,25}\b(?:swollen|swelling|swells?|puffed up|puffy)\b`,
  // difficulty breathing, swallowing or opening the mouth
  String.raw`\b(?:can'?t|cannot|unable to|struggling to|trouble|difficulty|hard to|difficult to|hardly)\b.{0,20}\b(?:breath\w*|swallow\w*|open (?:my |the )?mouth)\b`,
  // bleeding that will not stop
  String.raw`\b(?:bleed\w*|blood)\b.{0,40}\b(?:won'?t stop|not stopping|can'?t stop|cannot stop|uncontrolled|a lot|lots|profuse|pouring|for hours|since (?:yesterday|last night))\b`,
  String.raw`\b(?:heavy|uncontrolled|severe|profuse|excessive|serious|constant)\s+(?:bleeding|blood loss)\b`,
  // trauma: knocked-out, broken or fractured teeth
  String.raw`\bknocked[- ]?out\b`,
  String.raw`\bknocked\b.{0,25}\b(?:tooth|teeth)\b`,
  String.raw`\b(?:tooth|teeth)\b.{0,20}\b(?:fell out|came out|knocked|avulsed)\b`,
  String.raw`\b(?:broke|broken|snapped|cracked|chipped|smashed|fractured|split)\b.{0,25}\b(?:tooth|teeth|jaw)\b`,
  String.raw`\b(?:tooth|teeth|jaw)\b.{0,20}\b(?:broke|broken|snapped|cracked|chipped|smashed|fractured|split)\b`,
  String.raw`\b(?:accident|injur\w*|fell over|hit (?:in|on) the (?:face|mouth|jaw))\b.{0,40}\b(?:tooth|teeth|mouth|jaw|face)\b`,
  // severe pain
  String.raw`\b(?:severe|unbearable|excruciating|agonising|agonizing|horrendous|intense|extreme|terrible)\b.{0,20}\b(?:pain|toothache|tooth ?ache|ache)\b`,
  String.raw`\b(?:pain|toothache|tooth ?ache)\b.{0,30}\b(?:unbearable|excruciating|severe|agony|killing me|can'?t sleep|cannot sleep|can'?t cope|cannot cope|worst)\b`,
  String.raw`\bin agony\b`,
  // abscess / pus
  String.raw`\babscess\w*|\bpus\b`,
  // fever with a tooth, jaw or face problem
  String.raw`\b(?:fever|feverish|high temperature)\b.{0,60}\b${MOUTH_AREA}\b`,
  String.raw`\b${MOUTH_AREA}\b.{0,60}\b(?:fever|feverish|high temperature)\b`,
  // numbness that has not worn off
  String.raw`\b(?:still|remains?|stayed?|stays?)\b.{0,15}\bnumb\w*`,
  String.raw`\bnumb\w*\b.{0,40}\b(?:since|won'?t go|not (?:going|wearing)|hours|days|still)\b`,
  String.raw`\bno feeling\b.{0,30}\b(?:lip|tongue|chin|face|cheek|jaw)\b`,
];

const CLINICAL_PATTERNS = [
  // symptoms
  String.raw`\b(?:toothache|tooth ?ache|pain\w*|aching|aches?|hurts?|hurting|sore|soreness|sensitiv\w*|throbb\w*|infect\w*|swollen|swelling|bleed\w*|bleeds|ulcers?|lumps?|rash|hives|itch\w*|blister\w*|irritat\w*|anaphyla\w*|burn(?:s|ed|ing)?|dry socket|numb\w*|tingl\w*)\b`,
  String.raw`\bloose (?:crown|filling|tooth|teeth|bridge|veneer|denture|brace|retainer)\b`,
  String.raw`\b(?:crown|filling|veneer|bridge|denture|brace|retainer|cap)\b.{0,20}\b(?:fell|came|dropped|popped|has come|have come|is out|is off)\b`,
  String.raw`\blost (?:a |my |the )?(?:filling|crown|veneer|cap)\b`,
  String.raw`\b(?:bad|funny|metallic|horrible) taste\b`,
  // reactions, anaesthetic, medication, health conditions
  String.raw`\b(?:allerg\w*|reaction|anaesthetic|anesthetic|medication|medicine|antibiotic\w*|painkiller\w*|ibuprofen|paracetamol|blood thinners?|warfarin|pregnan\w*|diabet\w*)\b`,
  // asks for a diagnosis, a recommendation or a safety judgement
  String.raw`\bis (?:it|this|that) (?:safe|normal|serious|dangerous)\b`,
  String.raw`\b(?:do|would|will|should|can|could) (?:you|the dentist|the hygienist) (?:think|recommend|suggest|advise|say)\b`,
  String.raw`\bwhat (?:do|would) you (?:recommend|suggest|advise)\b`,
  String.raw`\bwhat (?:should|can|could|shall) i (?:take|use|try|put|apply|rinse|eat|drink)\b`,
  String.raw`\b(?:think|if|do|does|will|would|might|may|could) (?:i|it|he|she|they|my \w+) (?:need|needs|require|requires)\b.{0,12}\b(?:root canal|crown|filling|extraction|implant|x-?ray|antibiotics?)\b`,
  String.raw`\bdiagnos\w*|\bx-?ray (?:result|show)\w*|\b(?:scan|x-?ray|test) results?\b`,
  String.raw`\b(?:safe|suitable) (?:for|to|during|if|when)\b|\b(?:am i|are we|would i be) suitable\b|\bwhich treatment\b|\bwhat treatment\b`,
];

const RULES: { reason: HandoffReason; pattern: RegExp }[] = [
  // URGENT clinical: red-flag symptoms. Checked first so they are never classed as anything milder.
  { reason: "urgent_clinical", pattern: new RegExp(URGENT_PATTERNS.join("|"), "i") },
  // Clinical (not an emergency): symptoms, reactions, medication, or a request for clinical judgement.
  { reason: "clinical_concern", pattern: new RegExp(CLINICAL_PATTERNS.join("|"), "i") },
  // Money back: a REQUEST for one. A question about the refund policy is answerable from the practice's information.
  { reason: "refund", pattern: /\b(?:want|need|demand|request|claim|expect|deserve|get|give me|like|asking for|ask for)\b.{0,25}\b(?:refund\w*|money back|reimburs\w*|compensat\w*)\b|\brefund me\b|\bchargeback\b|\bget my (?:deposit|money) back\b|\bwant my money\b|^\s*refund\b/i },
  // Complaints.
  { reason: "complaint", pattern: /\b(complain\w*|unhappy|disappointed|disappointing|terrible|awful|appalled|disgust\w*|rude|unacceptable|not happy|bad service|poor service|ruined|damaged|worst|furious|angry|lawyer|solicitor|negligen\w*|malpractice|gdc|care quality commission|cqc|ombudsman)\b/i },
  // Existing appointments: changing or cancelling.
  { reason: "change_or_cancel", pattern: /\b(cancel(?:ling)?\b(?! polic)|reschedul\w*|re-?book\w*|postpone\w*|(?:move|change|swap|alter)\b.{0,30}\b(?:appointment|booking|slot|session|visit)|can'?t make it|cannot make it|won'?t make it|running late|need to change)\b/i },
  // Asks for a person.
  { reason: "human_request", pattern: /\b(speak|talk|chat|connect|put me through|transfer me)\b.{0,20}\b(human|person|someone|somebody|manager|staff|receptionist|dentist|owner|team|agent|real|nurse)\b|\b(real person|real human|a human|human being|call me|phone me|ring me|give me a call)\b|\b(?:get|fetch|want|need|bring)\b.{0,12}\b(?:the |a |your )?(?:manager|owner|supervisor)\b/i },
];

/**
 * An administrative question that merely MENTIONS emergencies ("do you offer emergency appointments?",
 * "how much is an emergency appointment?") is answerable from the practice's information. The symptom
 * rules still fire first, so a question that also describes symptoms is escalated.
 */
const EMERGENCY_ADMIN_QUESTION = /\b(?:how much|what(?:'s| is) (?:the |your )?(?:price|cost|fee|charge)|do you (?:offer|have|provide|do|run)|are you (?:open|offering|doing)|what are your|is there an?|does the practice (?:offer|have|provide)|what(?:'s| is) your)\b[^.!]*\b(?:emergency|emergencies|urgent)\b/i;
const EMERGENCY_WORD = /\b(?:emergenc\w*|urgent(?:ly)?)\b/i;

/** Asking ABOUT a policy is not a request for the thing. These stop the rules above firing on policy questions. */
const POLICY_QUESTION = /\b(?:refund|cancellation|cancelation|returns?)\s+polic(?:y|ies)\b|\bdo you (?:offer|give|do|allow|have) (?:a |any )?(?:refunds?|cancellations?)\b|\bwhat(?:'s| is)? (?:your |the )?(?:refund|cancellation)\b|\bwhat (?:happens )?if (?:i|we)(?:'m| am| are)? (?:cancel|miss|running late|late|a bit late|going to be late)\b/i;

export function detectHandoff(text: string): { reason: HandoffReason; matched: string } | null {
  const isPolicyQuestion = POLICY_QUESTION.test(text);
  for (const { reason, pattern } of RULES) {
    if (isPolicyQuestion && (reason === "refund" || reason === "change_or_cancel")) continue;
    const m = text.match(pattern);
    if (m) return { reason, matched: m[0].slice(0, 60) };
    // The word "emergency" itself escalates, unless it is clearly an administrative question about the service.
    if (reason === "urgent_clinical") {
      const e = text.match(EMERGENCY_WORD);
      if (e && !EMERGENCY_ADMIN_QUESTION.test(text)) return { reason, matched: e[0] };
    }
  }
  return null;
}

/** Fixed wording for forced handovers. Written by us, so it is always safe: no advice, no promises. */
export const HANDOFF_REPLIES: Record<HandoffReason, string> = {
  human_request: "Of course. I've asked a member of the team to take over this conversation. They'll reply to you here as soon as they can.",
  complaint: "I'm sorry to hear that. I've passed your message to the practice team so they can look into it personally. They'll be in touch with you here soon.",
  refund: "Thanks for letting us know. I've passed this to the practice team, who handle refunds personally. They'll get back to you here soon.",
  clinical_concern: "Thank you for telling us. I can't give clinical advice, so I've passed your message to the practice team straight away. They'll get back to you here as soon as possible. If it gets worse or you're worried, please phone the practice.",
  urgent_clinical: "I'm sorry you're dealing with this. If you have difficulty breathing or swallowing, swelling that is spreading to your eye or neck, or bleeding that won't stop, call 999 or go to A&E now. For any other urgent dental problem, please phone the practice, or call NHS 111 if we're closed. I've alerted the team, who will get back to you here as soon as they can.",
  change_or_cancel: "No problem. I've passed this to the practice team, who manage existing appointments. They'll reply here to sort it out with you.",
  low_confidence: "I'm not able to answer that accurately, so I've asked the practice team to get back to you here. Thanks for your patience.",
  other: "I've passed your message to the practice team and they'll get back to you here soon.",
};

export const FALLBACK_REPLY = HANDOFF_REPLIES.low_confidence;

/** Reasons where a person must take over: the AI is paused until staff resume it. */
export const PAUSING_REASONS: ReadonlySet<HandoffReason> = new Set(["human_request", "complaint", "refund", "clinical_concern", "urgent_clinical", "change_or_cancel"]);
export const pausesAi = (reason: HandoffReason) => PAUSING_REASONS.has(reason);

/** When the practice has not told us the answer: honest, helpful, and the team is asked to follow up. */
export const NO_INFORMATION_REPLY = "I'm sorry, I don't have that information to hand, so I've asked the practice team to get back to you here. In the meantime I can help with our prices, opening hours or an appointment request.";

/** The wording the practice requires when a request is submitted. Never claims a booking. */
export const APPOINTMENT_SUBMITTED = "I've passed your appointment request to the practice. The team will contact you to confirm the date and time.";

// ---------------------------------------------------------------------------
// After the model
// ---------------------------------------------------------------------------
export type ReplyCheck = { ok: true } | { ok: false; reason: string };

const CONFIRMATION_CLAIM = /\b(?:confirmed|you(?:'re| are) (?:all )?(?:booked|set|confirmed)|(?:is|are|been) booked|booked (?:you )?in|booking (?:is )?(?:complete|done|made)|(?<!\bnot )(?<!n't )(?<!\bnever )(?<!\bfully )\bbooked\b|\bsecured\b|see you (?:on|at|then|soon on)|reserved for you|locked in)\b/i;

// An affirmative claim that a specific slot exists. Negations ("I can't confirm availability") are fine.
const AVAILABILITY_CLAIM = /\b(?:we have (?:a |an |some )?(?:slot|slots|opening|openings|space|availability|appointment|appointments)|there (?:is|are) (?:a |an |some )?(?:slot|slots|opening|openings|space|availability)|(?:is|are) (?:free|available) (?:on|at|from)|(?:we(?:'re| are)|i(?:'m| am)) (?:free|available|open) (?:on|at|from|then)|we can (?:fit|squeeze) you|that (?:time|day|slot) (?:is|works)|fully booked|no availability)\b/i;

// Clinical advice, diagnosis, treatment recommendations and reassurance. The assistant is administrative only.
const MEDICAL_ADVICE = new RegExp([
  String.raw`\byou should(?: also| then| now| probably| really)? (?:see|visit|consult|take|use|apply|stop|rinse|avoid|try|brush|floss|eat|drink|rest|keep|gargle|chew|massage)\b`,
  String.raw`\bi(?:'d| would)? (?:recommend|advise|suggest)\b`,
  String.raw`\bdiagnos\w+`,
  String.raw`\bsafe for (?:you|your)\b|\bsuitable for (?:your|you)\b|\bwon'?t (?:harm|damage|hurt)\b|\b(?:is|are) (?:safe|suitable) (?:if|for|during|when)\b`,
  String.raw`\b(?:ibuprofen|paracetamol|painkillers?|pain relief|antibiotics?|aspirin|nurofen|co-?codamol|medication)\b`,
  String.raw`\b(?:rinse|gargle)\b.{0,25}\b(?:salt|water|mouthwash|chlorhexidine)\b|\bsalt water\b|\bclove oil\b|\b(?:ice pack|cold compress|warm compress)\b`,
  String.raw`\bapply (?:a |an |some )?(?:cold|ice|gel|cream|pressure|heat|ointment)\b`,
  String.raw`\byou (?:probably|likely) (?:have|need)\b|\bit(?:'s| is) (?:probably|likely)\b`,
  String.raw`\bit sounds like\b|\bsounds like (?:an? )?(?:infection|abscess|cavity|decay|gum disease|nerve)\b`,
  String.raw`\bnothing to worry about\b|\bnot (?:serious|a concern|dangerous)\b|\b(?:it|that|this)(?:'s| is) (?:perfectly |completely |totally )?normal\b|\b(?:are|is) (?:perfectly |completely )?normal\b`,
  String.raw`\byou (?:need|require|will need) (?:a |an )?(?:root canal|crown|filling|extraction|implant|x-?ray|antibiotics?)\b`,
  String.raw`\bavoid (?:eating|chewing|drinking|brushing|hot|cold|spicy|hard|sticky|sugary|smoking|alcohol|food|drinks?)\b`,
].join("|"), "i");

const PRICE_TOKEN = /(?:£|\$|€)\s?(\d+(?:[.,]\d{1,2})?)/g;

/** Text the PRACTICE wrote (policies, FAQ answers, descriptions). Quoting it is always allowed. */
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

  // Practice-authored wording (e.g. "A £20 deposit is taken when your appointment is confirmed.") may
  // legitimately contain words the claim checks look for. Sentences quoted verbatim are exempt;
  // everything the model wrote itself is checked.
  const trusted = trustedTexts(knowledge);
  const trustedSet = new Set(trusted.flatMap(sentences));
  const original = sentences(text).filter((s) => !trustedSet.has(s)).join(" ");

  if (CONFIRMATION_CLAIM.test(original)) return { ok: false, reason: "claims a booking or confirmation" };
  if (AVAILABILITY_CLAIM.test(original)) return { ok: false, reason: "claims availability" };
  if (MEDICAL_ADVICE.test(original)) return { ok: false, reason: "gives clinical advice, a diagnosis or a treatment recommendation" };

  // Prices the model writes must match a listed service price. Amounts inside sentences quoted
  // verbatim from the practice's policies/FAQs are already exempt (they were removed above), so a
  // deposit amount cannot be passed off as a treatment price.
  const allowed = knownPrices(knowledge);
  for (const m of original.matchAll(PRICE_TOKEN)) {
    const value = Number(m[1].replace(",", "."));
    if (![...allowed].some((p) => Math.abs(p - value) < 0.005)) return { ok: false, reason: `mentions a price (${m[0]}) that is not in the practice's price list` };
  }
  return { ok: true };
}
