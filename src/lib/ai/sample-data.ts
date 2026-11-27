/**
 * Sample salon information for trying the simulator before the Services/FAQ screens exist.
 * It is loaded only into a salon that has NO services and NO FAQs, and only from the mock-mode
 * simulator. It is ordinary editable data once loaded: delete or change it in Supabase's table
 * editor (or in the dashboard once those screens are built).
 */
export const SAMPLE_SERVICES = [
  { name: "Gel Manicure", category: "Nails", description: "Long-lasting gel polish with nail prep and shaping.", price_cents: 3500, price_is_from: false, duration_minutes: 45, sort_order: 1, keywords: "gel nails, gel polish, shellac, mani" },
  { name: "Classic Manicure", category: "Nails", description: "Nail shaping, cuticle care and regular polish.", price_cents: 2200, price_is_from: false, duration_minutes: 30, sort_order: 2, keywords: null },
  { name: "Acrylic Full Set", category: "Nails", description: null, price_cents: 4500, price_is_from: true, duration_minutes: 90, sort_order: 3, keywords: "acrylic nails, nail extensions, full set" },
  { name: "Acrylic Infills", category: "Nails", description: "Maintenance for an existing acrylic set.", price_cents: 3000, price_is_from: false, duration_minutes: 60, sort_order: 3, keywords: "refill, fill, acrylic refill, top up" },
  { name: "Gel Pedicure", category: "Feet", description: null, price_cents: 4000, price_is_from: false, duration_minutes: 60, sort_order: 4, keywords: "pedi, toes, feet" },
  { name: "Brow Shape & Tint", category: "Brows", description: null, price_cents: 1800, price_is_from: false, duration_minutes: 30, sort_order: 5, keywords: "eyebrows, brow tint, brow shaping" },
  { name: "Nail Art Consultation", category: "Nails", description: "A chat about designs. Pricing depends on the design.", price_cents: null, price_is_from: false, duration_minutes: 15, sort_order: 6, keywords: null },
] as const;

export const SAMPLE_FAQS = [
  { question: "Do you take walk-ins?", answer: "Yes, subject to availability, but booking ahead is best.", sort_order: 1 },
  { question: "Is there parking nearby?", answer: "There is a public car park on Mill Lane, a two minute walk away.", sort_order: 2 },
  { question: "Do you accept card payments?", answer: "Yes, we accept all major cards and contactless.", sort_order: 3 },
  { question: "How long do gel nails last?", answer: "Most customers get two to three weeks. We recommend a refresh every three weeks.", sort_order: 4 },
] as const;

export const SAMPLE_ENTRIES = [
  { kind: "promotion", title: "Student offer", body: "Students get 10% off any service with a valid student card.", keywords: "university college discount", sort_order: 1 },
] as const;

export const SAMPLE_SETTINGS = {
  cancellation_policy: "Please give 24 hours' notice to cancel or change an appointment. Late cancellations may be charged 50% of the service price.",
  deposit_policy: "A £10 deposit is taken when your appointment is confirmed.",
  late_arrival_policy: "If you are more than 15 minutes late we may need to shorten or rebook your appointment.",
  refund_policy: "We do not offer refunds on completed services, but we will always put things right if you are unhappy.",
  payment_methods: "We accept all major cards, contactless and cash.",
  appointment_preparation: "Please arrive with clean, polish-free nails. Remove any existing gel or acrylic only if we have agreed it in advance.",
  parking_directions: "There is a public car park on Mill Lane, a two minute walk away.",
} as const;

export const SAMPLE_HOURS = {
  mon: { open: "09:00", close: "17:30" }, tue: { open: "09:00", close: "17:30" }, wed: { open: "09:00", close: "17:30" },
  thu: { open: "09:00", close: "19:00" }, fri: { open: "09:00", close: "17:30" }, sat: { open: "09:00", close: "16:00" },
  sun: { closed: true },
} as const;
