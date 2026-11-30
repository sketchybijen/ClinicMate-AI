import { formatOpeningHours, formatPrice } from "../knowledge";
import { parseRequestedDate, parseRequestedTime } from "../dates";
import { TOPIC_WORDS, canonicalTokens, rank, refersToEarlier, topics, type Rankable } from "../retrieval";
import { NO_INFORMATION_REPLY } from "../safety";
import { QUESTIONS, isCollectionQuestion, missingFields } from "../templates";
import type { AiProvider, AiRequest, AiResponse, ChatMessage, CollectedFields, Knowledge, ServiceInfo } from "../types";

/**
 * OFFLINE, RULE-BASED STAND-IN for the language model. It is NOT an LLM.
 *
 * It exists so the whole pipeline can be run and tested with no API key or cost. It speaks the same
 * JSON contract as the real model and its output goes through exactly the same validation and safety
 * code, so everything downstream of the model is exercised for real. It cannot tell you how well a
 * real model will phrase or understand things: that is only learnable with AI_MODE=live.
 *
 * It follows the same policy the real prompt sets: answer first (using the conversation so far,
 * synonyms, and every relevant record), ask a clarifying question when unsure, and say the
 * information is not available (asking the team to follow up) only when it truly is not.
 */
export class MockAiProvider implements AiProvider {
  readonly name = "mock" as const;
  readonly model = "rule-based-v2";
  async generate(req: AiRequest): Promise<AiResponse> { return respond(req); }
}

/** Words that appear in many service names or in the practice's own name, so they never identify one service. */
const GENERIC = new Set([...TOPIC_WORDS, "treatment", "service", "dental", "dentist", "practice", "clinic", "care", "welcome", "appointment"]);

const NEXT_STEP = " Would you like to request an appointment?";

// ---------------------------------------------------------------------------
// Matching services
// ---------------------------------------------------------------------------
const asRankable = (s: ServiceInfo): Rankable => ({ id: s.id, name: s.name, keywords: s.keywords, category: s.category, extra: `${s.description ?? ""} ${s.additionalInfo ?? ""}` });

/** Services the text clearly refers to: every service tied for the best score (so "check-up" lists every kind of check-up). */
export function matchServices(text: string, services: ServiceInfo[]): ServiceInfo[] {
  const byId = new Map(services.map((s) => [s.id, s]));
  const ranked = rank(services.map(asRankable), text, GENERIC);
  if (!ranked.length) return [];
  const top = ranked[0].score;
  return ranked.filter((r) => r.score >= top).map((r) => byId.get(r.item.id)!);
}

/** The single service the text refers to, or null when none or ambiguous. */
export function matchService(text: string, services: ServiceInfo[]): ServiceInfo | null {
  const lower = text.toLowerCase();
  const exact = services.filter((s) => lower.includes(s.name.toLowerCase()));
  if (exact.length === 1) return exact[0];
  const m = matchServices(text, services);
  return m.length === 1 ? m[0] : null;
}

/** What the conversation was about before the current message: the services most recently discussed. */
function topicServices(history: ChatMessage[], services: ServiceInfo[]): ServiceInfo[] {
  const earlier = history.slice(0, -1);
  for (let i = earlier.length - 1; i >= 0; i--) {
    const m = matchServices(earlier[i].content, services);
    if (m.length) return m;
  }
  return [];
}

// ---------------------------------------------------------------------------
// Extracting appointment details
// ---------------------------------------------------------------------------
const NOT_NAMES = new Set(["looking", "wondering", "interested", "after", "just", "here", "trying", "hoping", "not", "wanting", "thinking", "free", "available", "going", "planning", "keen", "ready", "sorry", "okay", "fine", "good", "great", "happy", "new", "a", "an", "the"]);
const cap = (w: string) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();

function extractName(text: string, askedForName: boolean): string | null {
  const m = text.match(/\b(?:my name is|my name's|i am|i'm|im|this is|it's|its|name's|call me|name:)\s+([a-z][a-z'’-]+(?:\s+[a-z][a-z'’-]+)?)/i);
  if (m) {
    const parts = m[1].split(/\s+/);
    if (!NOT_NAMES.has(parts[0].toLowerCase())) return parts.filter((p) => !NOT_NAMES.has(p.toLowerCase())).slice(0, 2).map(cap).join(" ");
  }
  if (askedForName) {
    const bare = text.trim().replace(/[.!]+$/, "");
    if (/^[a-z][a-z'’-]*(\s+[a-z][a-z'’-]*){0,2}$/i.test(bare) && !NOT_NAMES.has(bare.toLowerCase())) return bare.split(/\s+/).map(cap).join(" ");
  }
  return null;
}

interface Extracted { fields: CollectedFields; ambiguous: ServiceInfo[] }

function extractFields(text: string, req: AiRequest, lastAssistant: string): Extracted {
  const out: CollectedFields = {};
  let ambiguous: ServiceInfo[] = [];
  const services = req.knowledge.services;
  const single = matchService(text, services);
  if (single) out.service_name = single.name;
  else {
    const several = matchServices(text, services);
    if (several.length > 1) ambiguous = several;
    // "book those" / "yes please": the service the conversation was just about.
    else if (!several.length && (refersToEarlier(text) || /^\s*(yes|yeah|yep|please|sure|ok|okay)\b/i.test(text))) {
      const topic = topicServices(req.messages, services);
      if (topic.length === 1) out.service_name = topic[0].name;
      else if (topic.length > 1) ambiguous = topic;
    }
  }
  const date = parseRequestedDate(text, req.today);
  if (date) out.preferred_date = date;
  const time = parseRequestedTime(text);
  if (time) out.preferred_time = time;
  const name = extractName(text, lastAssistant.includes(QUESTIONS.name));
  if (name) out.customer_name = name;
  const note = text.match(/\bnotes?:\s*(.{3,200})/i);
  if (note) out.notes = note[1].trim();
  return { fields: out, ambiguous };
}

// ---------------------------------------------------------------------------
// Building answers
// ---------------------------------------------------------------------------
const EMPTY_FIELDS = { service_name: null, customer_name: null, preferred_date: null, preferred_time: null, notes: null };
const toFields = (c: CollectedFields) => ({
  service_name: c.service_name ?? null, customer_name: c.customer_name ?? null,
  preferred_date: c.preferred_date ?? null, preferred_time: c.preferred_time ?? null, notes: c.notes ?? null,
});

function answer(intent: AiResponse["intent"], reply: string): AiResponse {
  return { intent, reply, action: "none", fields: { ...EMPTY_FIELDS }, handoff_required: false, handoff_reason: null };
}

/** The practice has not told us the answer: say so, offer next steps, ask the team to follow up. */
const unavailable = (): AiResponse => ({
  intent: "unknown", reply: NO_INFORMATION_REPLY, action: "handoff", fields: { ...EMPTY_FIELDS }, handoff_required: true, handoff_reason: "low_confidence",
});

const clarify = (reply: string): AiResponse => ({ intent: "unknown", reply, action: "none", fields: { ...EMPTY_FIELDS }, handoff_required: false, handoff_reason: null });

const list = (names: string[]) => (names.length <= 1 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

function priceAnswer(services: ServiceInfo[], currency: string): string | null {
  const priced = services.filter((s) => s.priceCents !== null);
  if (!priced.length) return null;
  if (priced.length === 1) {
    const s = priced[0];
    return `${s.name} is ${formatPrice(s, currency)}${s.durationMinutes ? ` and takes about ${s.durationMinutes} minutes` : ""}.${NEXT_STEP}`;
  }
  const unpriced = services.filter((s) => s.priceCents === null);
  return `Here are the prices: ${priced.map((s) => `${s.name} ${formatPrice(s, currency)}`).join(", ")}.${unpriced.length ? ` I don't have a price listed for ${list(unpriced.map((s) => s.name))}.` : ""}${NEXT_STEP}`;
}

const describe = (s: ServiceInfo, currency: string) => {
  const price = formatPrice(s, currency);
  return `${s.name}${s.description ? `: ${s.description}` : ""}${s.additionalInfo ? ` ${s.additionalInfo}` : ""}${price ? ` It's ${price}.` : ""}`.trim();
};

/** Answers from the practice's FAQs and notes, matching on meaning (synonyms + the practice's keywords). Quotes the answer verbatim. */
function knowledgeAnswer(text: string, k: Knowledge, ignore: Set<string> = new Set(["booking"])): string | null {
  const items: (Rankable & { answer: string })[] = [
    ...k.faqs.map((f, i) => ({ id: `f${i}`, name: f.question, keywords: f.keywords, extra: "", answer: f.answer })),
    ...(k.entries ?? []).map((e, i) => ({ id: `e${i}`, name: e.title, keywords: e.keywords, extra: e.body, answer: e.body })),
  ];
  const best = rank(items, text, ignore)[0];
  // Needs at least one strong (question/keyword) match, not just a stray word in an answer.
  return best && best.score >= 3 ? best.item.answer : null;
}

function informationAnswer(req: AiRequest, text: string): AiResponse | null {
  const k = req.knowledge;
  const st = k.settings;
  const currency = k.practice.currency;
  const lower = text.toLowerCase();
  const history = req.messages;

  let tp = topics(text);
  const isRef = refersToEarlier(text);
  const wantsOverview = /\b(services|treatments|what do you (do|offer)|what (else )?can you do|menu)\b/.test(lower);
  const asksOffer = !wantsOverview && !/^\s*(what|which)\b/.test(lower) && /\b(do you|can you|are you able to|will you)\s+(offer|do|have|provide|stock)\b/.test(lower);
  const mentioned = matchServices(text, k.services);

  // Short follow-ups inherit the earlier question's topic: "What about the hygienist?" after a price question is a price question.
  // Only genuine follow-ups inherit: pronouns, "what about X", "and X", or a bare service name. A short but
  // self-contained question ("how long does a hygienist appointment take?") keeps its own meaning.
  const isFollowUp = isRef || /^\s*(and|also|what about|how about)\b/i.test(text) || (mentioned.length > 0 && canonicalTokens(text).length <= 3);
  if (!tp.size && isFollowUp && !asksOffer) {
    const earlierUser = history.slice(0, -1).filter((m) => m.role === "user").map((m) => m.content).reverse();
    for (const t of earlierUser) { const inherited = topics(t); if (inherited.size) { tp = inherited; break; } }
  }

  // "Do you offer that?" points at the earlier topic; "Do you offer finance?" asks about something specific and must not inherit it.
  const hasSpecificTerms = canonicalTokens(text).some((t) => !GENERIC.has(t) && !TOPIC_WORDS.has(t));
  const target = mentioned.length ? mentioned : (isRef || tp.has("price") || (asksOffer && !hasSpecificTerms) ? topicServices(history, k.services) : []);

  // --- prices ---------------------------------------------------------------
  if (tp.has("price")) {
    if (target.length) {
      const reply = priceAnswer(target, currency);
      return reply ? answer("price_enquiry", reply) : unavailable();
    }
    const priced = k.services.filter((s) => s.priceCents !== null).slice(0, 8);
    if (!priced.length) return unavailable();
    return answer("price_enquiry", `Here are some of our prices: ${priced.map((s) => `${s.name} ${formatPrice(s, currency)}`).join(", ")}.${NEXT_STEP}`);
  }

  // --- "Do you offer that / X?" ---------------------------------------------
  if (asksOffer && !tp.size) {
    if (target.length) {
      return answer("service_information", `Yes, we offer ${list(target.map((s) => s.name))}.${target.length === 1 && target[0].priceCents !== null ? ` ${target[0].name} is ${formatPrice(target[0], currency)}.` : ""}${NEXT_STEP}`);
    }
    const fromNotes = knowledgeAnswer(text, k);
    return fromNotes ? answer("policy_question", fromNotes) : unavailable();
  }

  // --- practice topics, answered from the practice's own fields --------------------
  const fromField = (value: string | null | undefined, intent: AiResponse["intent"]) => (value ? answer(intent, value) : null);
  if (tp.has("hours")) {
    const hours = formatOpeningHours(k.practice.openingHours);
    if (hours) return answer("opening_hours", `Our opening hours are: ${hours}.`);
  }
  if (tp.has("parking")) { const r = fromField(st.parkingDirections, "location") ?? (knowledgeAnswer(text, k) ? answer("location", knowledgeAnswer(text, k)!) : null); if (r) return r; }
  if (tp.has("location")) { if (k.practice.address) return answer("location", `We're at ${k.practice.address}.${st.parkingDirections ? ` ${st.parkingDirections}` : ""}`); }
  if (tp.has("payment")) { const r = fromField(st.paymentMethods, "policy_question") ?? (knowledgeAnswer(text, k) ? answer("policy_question", knowledgeAnswer(text, k)!) : null); if (r) return r; }
  if (tp.has("deposit")) { const r = fromField(st.depositPolicy, "policy_question"); if (r) return r; }
  if (tp.has("late")) { const r = fromField(st.lateArrivalPolicy, "policy_question"); if (r) return r; }
  if (tp.has("refund")) { const r = fromField(st.refundPolicy, "policy_question"); if (r) return r; }
  if (tp.has("cancel")) { const r = fromField(st.cancellationPolicy, "policy_question"); if (r) return r; }
  if (tp.has("prepare")) { const r = fromField(st.appointmentPreparation, "policy_question"); if (r) return r; }
  if (tp.has("promotion")) {
    // A specific question ("discount for students", "gift vouchers") is answered by the specific note or FAQ,
    // matched on its OTHER words. Only a general question ("any offers?") lists the current promotions.
    const specific = knowledgeAnswer(text, k, new Set(["promotion", "booking"]));
    if (specific) return answer("policy_question", specific);
    const promos = (k.entries ?? []).filter((e) => e.kind === "promotion");
    if (promos.length) return answer("policy_question", promos.map((p) => `${p.title}: ${p.body}`).join("\n"));
    return answer("policy_question", `I don't have any special offers listed at the moment. I can share our prices if that helps.`);
  }

  // --- the practice's FAQs and notes, matched by meaning ------------------------
  const fromKnowledge = knowledgeAnswer(text, k);
  if (fromKnowledge) return answer("policy_question", fromKnowledge);

  // --- services ----------------------------------------------------------------
  if (mentioned.length) {
    return answer("service_information", `${mentioned.slice(0, 3).map((s) => describe(s, currency)).join("\n")}${NEXT_STEP}`);
  }
  if (wantsOverview) {
    if (!k.services.length) return unavailable();
    return answer("service_information", `We offer ${list(k.services.map((s) => s.name))}. Would you like prices, or to request an appointment?`);
  }
  if (isRef) {
    const t = topicServices(history, k.services);
    if (t.length) return answer("service_information", `${t.slice(0, 3).map((s) => describe(s, currency)).join("\n")}${NEXT_STEP}`);
  }
  return null;
}

function respond(req: AiRequest): AiResponse {
  const k = req.knowledge;
  const userMsgs = req.messages.filter((m) => m.role === "user");
  const text = userMsgs[userMsgs.length - 1]?.content ?? "";
  const lastAssistant = [...req.messages].reverse().find((m) => m.role === "assistant")?.content ?? "";
  const lower = text.toLowerCase();
  const collecting = Object.keys(req.collected).some((key) => key !== "customer_name") || isCollectionQuestion(lastAssistant);

  // Defence in depth: the application intercepts these before calling a model, but a model must still handle them.
  if (/\b(speak|talk)\b.*\b(person|human|someone)\b/.test(lower)) return { ...unavailable(), intent: "human_request", handoff_reason: "human_request" };

  const tp = topics(text);
  const infoTopics = [...tp].filter((t) => t !== "booking");
  const isQuestion = /\?/.test(text) || /^\s*(what|how|when|where|why|do|does|is|are|can|could|will|which|who)\b/i.test(text);
  const wantsBooking = tp.has("booking") && !(infoTopics.length > 0 && isQuestion);
  const { fields: extracted, ambiguous } = extractFields(text, req, lastAssistant);
  const providedDetail = Object.keys(extracted).length > 0 || ambiguous.length > 0;

  // 1. Appointment flow: an explicit request, or answering one of our questions.
  if (wantsBooking || (collecting && providedDetail && !isQuestion)) return bookingTurn(req, extracted, ambiguous);

  // 2. Greeting (the whole message is just a greeting).
  if (/^\s*(hi|hello|hey|hiya|hi there|hello there|good (morning|afternoon|evening))\b[\s!.,]*$/i.test(text)) {
    return answer("greeting", k.settings.greetingMessage ?? `Hi! Welcome to ${k.practice.name}. How can I help you today?`);
  }

  // 3. Questions: answer from the practice's information, using the conversation for context.
  const info = informationAnswer(req, text);
  if (info) return info;

  // 4. Mid-booking but no usable detail: keep going rather than give up.
  if (collecting) return bookingTurn(req, {}, []);

  // 5. Too vague to act on: ask, do not escalate.
  if (canonicalTokens(text).length <= 1 && !isQuestion) {
    return clarify("Could you tell me a little more about what you'd like to know? I can help with prices, opening hours, our services or an appointment request.");
  }

  // 6. A clear question the practice's information does not cover.
  return unavailable();
}

function bookingTurn(req: AiRequest, extracted: CollectedFields | Extracted["fields"], ambiguous: ServiceInfo[]): AiResponse {
  const merged: CollectedFields = { ...req.collected, ...extracted };
  const missing = missingFields(merged);
  const k = req.knowledge;
  if (missing.length === 0) {
    return { intent: "appointment_request", reply: "Thanks, I have everything I need.", action: "submit_appointment_request", fields: toFields(merged), handoff_required: false, handoff_reason: null };
  }
  const next = missing[0];
  let reply: string = QUESTIONS[next];
  if (next === "service" && ambiguous.length > 1) reply = `${QUESTIONS.service} Did you mean ${list(ambiguous.map((s) => s.name))}?`;
  else if (next === "service" && k.services.length) reply = `${QUESTIONS.service} We offer ${list(k.services.slice(0, 6).map((s) => s.name))}.`;
  return { intent: "appointment_request", reply, action: "collect_appointment_details", fields: toFields(merged), handoff_required: false, handoff_reason: null };
}
