import type { Knowledge } from "@/lib/ai/types";

/** A realistic salon used across the AI tests. */
export function glowNails(): Knowledge {
  return {
    salon: {
      name: "Glow Nails & Beauty", category: "nails", address: "12 High Street, Leeds, LS1 4AB", phone: "+441132345678",
      email: null, website: null, timezone: "Europe/London", currency: "GBP",
      openingHours: {
        mon: { open: "09:00", close: "17:30" }, tue: { open: "09:00", close: "17:30" }, wed: { open: "09:00", close: "17:30" },
        thu: { open: "09:00", close: "19:00" }, fri: { open: "09:00", close: "17:30" }, sat: { open: "09:00", close: "16:00" }, sun: { closed: true },
      },
    },
    settings: {
      greetingMessage: null,
      cancellationPolicy: "Please give 24 hours' notice. Late cancellations may be charged 50%.",
      depositPolicy: "A £10 deposit is taken when your appointment is confirmed.",
      bookingInstructions: null,
    },
    services: [
      { id: "11111111-1111-4111-8111-111111111111", name: "Gel Manicure", category: "Nails", description: "Long-lasting gel polish.", priceCents: 3500, priceIsFrom: false, durationMinutes: 45 },
      { id: "22222222-2222-4222-8222-222222222222", name: "Acrylic Full Set", category: "Nails", description: null, priceCents: 4500, priceIsFrom: true, durationMinutes: 90 },
      { id: "33333333-3333-4333-8333-333333333333", name: "Brow Shape & Tint", category: "Brows", description: null, priceCents: 1800, priceIsFrom: false, durationMinutes: 30 },
      { id: "44444444-4444-4444-8444-444444444444", name: "Nail Art Consultation", category: "Nails", description: "Chat about designs.", priceCents: null, priceIsFrom: false, durationMinutes: 15 },
    ],
    faqs: [
      { question: "Do you take walk-ins?", answer: "Yes, subject to availability, but booking ahead is best." },
      { question: "Is there parking nearby?", answer: "There is a public car park on Mill Lane, a two minute walk away." },
      { question: "Do you accept card payments?", answer: "Yes, we accept all major cards and contactless." },
    ],
  };
}

/** A different salon, used to prove data never crosses between salons. */
export function otherSalon(): Knowledge {
  const k = glowNails();
  return {
    ...k,
    salon: { ...k.salon, name: "Lash Lounge", category: "lashes_brows", address: "9 Queen Street, Bristol, BS1 5AA" },
    services: [{ id: "99999999-9999-4999-8999-999999999999", name: "Classic Lash Extensions", category: "Lashes", description: null, priceCents: 6000, priceIsFrom: false, durationMinutes: 120 }],
    faqs: [{ question: "Do you offer patch tests?", answer: "Yes, free of charge 48 hours before your first visit." }],
  };
}
