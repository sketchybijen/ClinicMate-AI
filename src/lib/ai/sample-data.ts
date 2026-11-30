/**
 * SYNTHETIC sample practice information for trying the simulator before real knowledge is entered.
 * Every name, price, address hint and policy below is invented. Nothing here describes a real practice,
 * person or patient, and none of it is clinical guidance.
 *
 * It is loaded only into a practice that has NO services and NO FAQs, and only from the mock-mode
 * simulator. It is ordinary editable data once loaded: delete or change it in the Knowledge Centre.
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

export const SAMPLE_HOURS = {
  mon: { open: "08:30", close: "17:30" }, tue: { open: "08:30", close: "17:30" }, wed: { open: "08:30", close: "17:30" },
  thu: { open: "08:30", close: "19:00" }, fri: { open: "08:30", close: "17:00" }, sat: { open: "09:00", close: "13:00" },
  sun: { closed: true },
} as const;
