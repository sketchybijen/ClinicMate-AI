import type { Knowledge } from "@/lib/ai/types";

/** A realistic (entirely synthetic) dental practice used across the AI tests. */
export function elmStreetDental(): Knowledge {
  return {
    practice: {
      name: "Elm Street Dental", address: "12 High Street, Leeds, LS1 4AB", phone: "+441132345678",
      email: null, website: null, timezone: "Europe/London", currency: "GBP",
      openingHours: {
        mon: { open: "09:00", close: "17:30" }, tue: { open: "09:00", close: "17:30" }, wed: { open: "09:00", close: "17:30" },
        thu: { open: "09:00", close: "19:00" }, fri: { open: "09:00", close: "17:30" }, sat: { open: "09:00", close: "16:00" }, sun: { closed: true },
      },
    },
    settings: {
      greetingMessage: null,
      cancellationPolicy: "Please give 24 hours' notice. Late cancellations may be charged 50%.",
      depositPolicy: "A £20 deposit is taken when your appointment is confirmed.",
      bookingInstructions: null,
    },
    services: [
      { id: "11111111-1111-4111-8111-111111111111", name: "Routine Check-up", category: "Examinations", description: "A regular examination.", priceCents: 5500, priceIsFrom: false, durationMinutes: 20 },
      { id: "22222222-2222-4222-8222-222222222222", name: "Composite Filling", category: "Restorative", description: null, priceCents: 9500, priceIsFrom: true, durationMinutes: 45 },
      { id: "33333333-3333-4333-8333-333333333333", name: "Hygienist Appointment", category: "Hygiene", description: null, priceCents: 7500, priceIsFrom: false, durationMinutes: 30 },
      { id: "44444444-4444-4444-8444-444444444444", name: "Aligner Consultation", category: "Orthodontics", description: "A chat about aligner options.", priceCents: null, priceIsFrom: false, durationMinutes: 30 },
    ],
    faqs: [
      { question: "Do you take walk-ins?", answer: "We work by appointment, so please book ahead." },
      { question: "Is there parking nearby?", answer: "There is a public car park on Mill Lane, a two minute walk away." },
      { question: "Do you accept card payments?", answer: "Yes, we accept all major cards and contactless." },
    ],
  };
}

/** A different practice, used to prove data never crosses between practices. */
export function otherPractice(): Knowledge {
  const k = elmStreetDental();
  return {
    ...k,
    practice: { ...k.practice, name: "Riverside Dental Care", address: "9 Queen Street, Bristol, BS1 5AA" },
    services: [{ id: "99999999-9999-4999-8999-999999999999", name: "Dental Implant Consultation", category: "Implants", description: null, priceCents: 6000, priceIsFrom: false, durationMinutes: 60 }],
    faqs: [{ question: "Do you offer payment plans?", answer: "Yes, monthly plans are available on larger treatment plans." }],
  };
}
