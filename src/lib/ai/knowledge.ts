import { DAYS, type OpeningHours } from "@/lib/validation/practice";
import type { Knowledge, ServiceInfo } from "./types";

const SYMBOLS: Record<string, string> = { GBP: "£", USD: "$", EUR: "€" };

/** 3500 -> "£35", 3550 -> "£35.50". The single place prices are formatted, so replies and checks agree. */
export function formatMoney(cents: number, currency: string): string {
  const symbol = SYMBOLS[currency] ?? `${currency} `;
  const whole = cents % 100 === 0;
  return `${symbol}${whole ? cents / 100 : (cents / 100).toFixed(2)}`;
}

export function formatPrice(s: Pick<ServiceInfo, "priceCents" | "priceIsFrom">, currency: string): string | null {
  if (s.priceCents === null) return null;
  return `${s.priceIsFrom ? "from " : ""}${formatMoney(s.priceCents, currency)}`;
}

const DAY_LABEL: Record<(typeof DAYS)[number], string> = { mon: "Mon", tue: "Tue", wed: "Wed", thu: "Thu", fri: "Fri", sat: "Sat", sun: "Sun" };

/** One line per day that has information. Days with no information are omitted, never assumed closed. */
export function formatOpeningHours(hours: OpeningHours): string | null {
  const lines = DAYS.flatMap((d) => {
    const h = hours[d];
    if (!h) return [];
    return [`${DAY_LABEL[d]}: ${"closed" in h ? "closed" : `${h.open}-${h.close}`}`];
  });
  return lines.length ? lines.join(", ") : null;
}

export function formatAddress(parts: { addressLine1?: string | null; addressLine2?: string | null; city?: string | null; postcode?: string | null }): string | null {
  const joined = [parts.addressLine1, parts.addressLine2, parts.city, parts.postcode].filter(Boolean).join(", ");
  return joined || null;
}

/** All prices a reply may legitimately mention, as plain numbers (35, 35.5). */
export function knownPrices(k: Knowledge): Set<number> {
  return new Set(k.services.filter((s) => s.priceCents !== null).map((s) => (s.priceCents as number) / 100));
}

/** Clinical (quote-only) wording must be repeated exactly. The prompt refers to this heading. */
export const CLINICAL_LABEL = "CLINICAL WORDING: repeat exactly, add nothing";

/** Renders the knowledge block placed in the model's prompt. */
export function renderKnowledge(k: Knowledge): string {
  const out: string[] = [];
  out.push(`PRACTICE: ${k.practice.name}`);
  out.push(`Address: ${formatAddressFromPractice(k) ?? "not provided"}`);
  out.push(`Phone: ${k.practice.phone ?? "not provided"}`);
  if (k.practice.website) out.push(`Website: ${k.practice.website}`);
  out.push(`Opening hours: ${formatOpeningHours(k.practice.openingHours) ?? "not provided"}`);
  const st = k.settings;
  if (st.parkingDirections) out.push(`Parking and directions: ${st.parkingDirections}`);
  if (st.cancellationPolicy) out.push(`Cancellation policy: ${st.cancellationPolicy}`);
  if (st.depositPolicy) out.push(`Deposit policy: ${st.depositPolicy}`);
  if (st.lateArrivalPolicy) out.push(`Late arrival policy: ${st.lateArrivalPolicy}`);
  if (st.refundPolicy) out.push(`Refund policy: ${st.refundPolicy}`);
  if (st.paymentMethods) out.push(`Payment methods: ${st.paymentMethods}`);
  if (st.appointmentPreparation) out.push(`Appointment preparation (${CLINICAL_LABEL}): ${st.appointmentPreparation}`);
  if (st.bookingInstructions) out.push(`Booking instructions: ${st.bookingInstructions}`);

  out.push("", "SERVICES (the only services offered):");
  if (k.services.length === 0) out.push("(none listed)");
  for (const s of k.services) {
    const price = formatPrice(s, k.practice.currency) ?? "price not listed";
    const dur = s.durationMinutes ? `, ${s.durationMinutes} min` : "";
    const cat = s.category ? ` [${s.category}]` : "";
    const aka = s.keywords ? ` (also called: ${s.keywords})` : "";
    out.push(`- ${s.name}${cat}${aka}: ${price}${dur}${s.description ? `. ${s.description}` : ""}${s.additionalInfo ? ` ${s.additionalInfo}` : ""}`);
  }

  out.push("", "FAQS:");
  if (k.faqs.length === 0) out.push("(none relevant)");
  for (const f of k.faqs) out.push(`Q: ${f.question}\nA: ${f.answer}`);

  if (k.entries?.length) {
    out.push("", "OTHER INFORMATION FROM THE PRACTICE (notes, promotions, special instructions, clinical wording):");
    for (const e of k.entries) {
      const tag = e.verbatimOnly ? `[${CLINICAL_LABEL}] [${e.categoryLabel ?? "Clinical"}] `
        : e.kind === "promotion" ? "[Promotion] "
        : e.kind === "instruction" ? "[Instruction] "
        : e.categoryLabel && e.category !== "practice_information" ? `[${e.categoryLabel}] ` : "";
      out.push(`- ${tag}${e.title}: ${e.body}`);
    }
  }
  return out.join("\n");
}

// Address is stored in the practice record as a single display string by the loader.
const formatAddressFromPractice = (k: Knowledge) => k.practice.address;
