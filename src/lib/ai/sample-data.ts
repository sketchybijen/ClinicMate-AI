/**
 * SYNTHETIC sample practice information for trying the simulator before real knowledge is entered.
 * Every name, price, address hint and policy below is invented. Nothing here describes a real practice,
 * person or patient, and none of it is clinical guidance.
 *
 * It is loaded only into a practice that has NO services and NO FAQs, and only from the mock-mode
 * simulator. It is ordinary editable data once loaded: delete or change it in the Knowledge Centre.
 *
 * Knowledge Centre v2 mapping: FAQs and entries become knowledge_items; each SAMPLE_SETTINGS value
 * becomes a "slot" item in the category named by SAMPLE_SETTING_SLOTS; SAMPLE_EXTRA_ITEMS includes
 * quote-only wording that is pre-marked as clinically reviewed so the simulator can demonstrate it.
 */
export const SAMPLE_SERVICES = [
  { name: "New Patient Examination", category: "Examinations", description: "A first visit with a dentist: a full examination and a chat about what you would like from your care.", price_cents: 8500, price_is_from: false, duration_minutes: 45, sort_order: 1, keywords: "first visit, new patient, registration, initial appointment" },
  { name: "Routine Check-up", category: "Examinations", description: "A regular examination for existing patients.", price_cents: 5500, price_is_from: false, duration_minutes: 20, sort_order: 2, keywords: "six monthly check up, review, recall" },
  { name: "Hygienist Appointment", category: "Hygiene", description: "A scale and polish with a dental hygienist.", price_cents: 7500, price_is_from: false, duration_minutes: 30, sort_order: 3, keywords: "scale and polish, hygiene, teeth cleaning, clean" },
  { name: "Teeth Whitening Consultation", category: "Cosmetic", description: "A consultation to talk through whitening options with the team.", price_cents: 3500, price_is_from: false, duration_minutes: 30, sort_order: 4, keywords: "whitening, bleaching, whiter teeth" },
  { name: "Composite Filling", category: "Restorative", description: null, price_cents: 9500, price_is_from: true, duration_minutes: 45, sort_order: 5, keywords: "white filling, tooth coloured filling" },
  { name: "Clear Aligner Consultation", category: "Orthodontics", description: "An initial consultation about clear aligners. Pricing depends on your treatment plan.", price_cents: null, price_is_from: false, duration_minutes: 30, sort_order: 6, keywords: "aligners, invisalign, braces, straighter teeth" },
  { name: "Emergency Appointment", category: "Urgent care", description: "An appointment for urgent dental problems, subject to availability.", price_cents: 7000, price_is_from: false, duration_minutes: 20, sort_order: 7, keywords: "urgent appointment, same day" },
] as const;

export const SAMPLE_FAQS = [
  { question: "Do you take walk-ins?", answer: "We work by appointment, so please book ahead. If you have an urgent problem, please phone the practice.", keywords: null, sort_order: 1 },
  { question: "Is there parking nearby?", answer: "There is a public car park on Mill Lane, a two minute walk from the practice.", keywords: null, sort_order: 2 },
  { question: "Do you accept card payments?", answer: "Yes, we accept all major cards and contactless.", keywords: null, sort_order: 3 },
  { question: "Do you offer payment plans or finance?", answer: "Yes, we offer monthly payment plans on larger treatment plans. The team can give you the details.", keywords: "finance, instalments, spread the cost", sort_order: 4 },
  { question: "Is the practice wheelchair accessible?", answer: "Yes, our ground floor surgery has step-free access.", keywords: "disabled access, step free, ramp", sort_order: 5 },
  { question: "What should I bring to my first visit?", answer: "Please bring photo ID and arrive 10 minutes early to complete our registration forms.", keywords: "new patient, first appointment, registration", sort_order: 6 },
  { question: "How much notice do you need to cancel an appointment?", answer: "We ask for 24 hours' notice if you need to cancel or change an appointment.", keywords: null, sort_order: 7 },
] as const;

export const SAMPLE_ENTRIES = [
  { kind: "promotion", title: "New patient offer", body: "A complimentary whitening consultation when you book a New Patient Examination.", keywords: "new patient discount free offer", sort_order: 1 },
  { kind: "instruction", title: "Urgent problems", body: "If you have an urgent dental problem, please phone the practice rather than messaging so the team can help you as quickly as possible.", keywords: "urgent emergency", sort_order: 2 },
] as const;

export const SAMPLE_SETTINGS = {
  cancellation_policy: "Please give 24 hours' notice to cancel or change an appointment. Late cancellations may be charged up to 50% of the appointment fee.",
  deposit_policy: "A £20 deposit is taken when your appointment is confirmed.",
  late_arrival_policy: "If you are more than 15 minutes late we may need to shorten or rebook your appointment.",
  refund_policy: "We do not offer refunds on completed treatment. If you are unhappy, please tell us and the practice manager will look into it.",
  payment_methods: "We accept all major cards, contactless and bank transfer.",
  appointment_preparation: "Please arrive 10 minutes before your first appointment to complete registration forms, and bring photo ID.",
  parking_directions: "There is a public car park on Mill Lane, a two minute walk from the practice.",
} as const;

/** Where each SAMPLE_SETTINGS value lives in Knowledge Centre v2: the item's category and title (its slot is the key). */
export const SAMPLE_SETTING_SLOTS = {
  cancellation_policy: { category: "policies", title: "Cancellation policy" },
  deposit_policy: { category: "policies", title: "Deposit policy" },
  late_arrival_policy: { category: "policies", title: "Late arrival policy" },
  refund_policy: { category: "policies", title: "Refund policy" },
  payment_methods: { category: "payment_options", title: "Payment methods" },
  appointment_preparation: { category: "preparation", title: "Appointment preparation" },
  parking_directions: { category: "opening_hours_locations", title: "Parking and directions" },
} as const satisfies Record<keyof typeof SAMPLE_SETTINGS, { category: string; title: string }>;

/** Other synthetic items: payment plans, the team, and aftercare wording (quote-only; seeded as clinically reviewed). */
export const SAMPLE_EXTRA_ITEMS = [
  { category: "payment_options", title: "Monthly payment plans", body: "Monthly payment plans are available on larger treatment plans. The team can talk you through the options.", keywords: "finance, instalments, spread the cost, plan", sort_order: 10, reviewed: false },
  { category: "clinicians", title: "Our team", body: "Dr Alex Sample (dentist) and Sam Example (dental hygienist) see patients at the practice. This is sample information.", keywords: "dentist, hygienist, team, who will I see, staff", sort_order: 11, reviewed: false },
  { category: "aftercare", title: "Your aftercare sheet", body: "Your dentist will give you a written aftercare sheet at your appointment. Please follow the sheet you were given. If you have any questions about it, phone the practice.", keywords: "aftercare, after treatment, instructions sheet", sort_order: 12, reviewed: true },
] as const;

export interface SampleItem {
  category: string; title: string; body: string; slot?: string; keywords?: string | null;
  data?: Record<string, unknown>; sort_order: number;
  /** Quote-only wording the simulator pre-marks as clinically reviewed so it can be demonstrated. */
  reviewed: boolean;
}

/** Every sample knowledge_items row, in one place (used by the simulator seed and by the tests). */
export function sampleItems(): SampleItem[] {
  return [
    ...SAMPLE_FAQS.map((f): SampleItem => ({ category: "faqs", title: f.question, body: f.answer, keywords: f.keywords, sort_order: f.sort_order, reviewed: false })),
    ...SAMPLE_ENTRIES.map((e): SampleItem => e.kind === "promotion"
      ? { category: "promotions", title: e.title, body: e.body, keywords: e.keywords, sort_order: e.sort_order, reviewed: false }
      : { category: "practice_information", title: e.title, body: e.body, keywords: e.keywords, sort_order: e.sort_order, data: { legacy_kind: e.kind }, reviewed: false }),
    ...(Object.keys(SAMPLE_SETTINGS) as (keyof typeof SAMPLE_SETTINGS)[]).map((slot, n): SampleItem => ({
      slot, category: SAMPLE_SETTING_SLOTS[slot].category, title: SAMPLE_SETTING_SLOTS[slot].title, body: SAMPLE_SETTINGS[slot], sort_order: 20 + n,
      reviewed: SAMPLE_SETTING_SLOTS[slot].category === "preparation",
    })),
    ...SAMPLE_EXTRA_ITEMS.map((x): SampleItem => ({ category: x.category, title: x.title, body: x.body, keywords: x.keywords, sort_order: x.sort_order, reviewed: x.reviewed })),
  ];
}

export const SAMPLE_HOURS = {
  mon: { open: "08:30", close: "17:30" }, tue: { open: "08:30", close: "17:30" }, wed: { open: "08:30", close: "17:30" },
  thu: { open: "08:30", close: "19:00" }, fri: { open: "08:30", close: "17:00" }, sat: { open: "09:00", close: "13:00" },
  sun: { closed: true },
} as const;
