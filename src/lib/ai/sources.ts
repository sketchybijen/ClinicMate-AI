import { canonicalTokens, words } from "./retrieval";
import { formatMoney } from "./knowledge";
import type { Knowledge } from "./types";

/**
 * Which pieces of the practice's information an answer appears to have used. Shown in "Test your AI"
 * so an owner can see whether a reply came from their knowledge. It is a transparent heuristic over
 * the reply text, not a record of the model's reasoning.
 */
export interface UsedSource { kind: "service" | "faq" | "note" | "policy" | "hours" | "address"; label: string }

const overlap = (reply: string, source: string) => {
  const a = new Set(canonicalTokens(reply));
  const b = canonicalTokens(source);
  return b.length ? b.filter((t) => a.has(t)).length / b.length : 0;
};
const quoted = (reply: string, source: string) => { const n = (s: string) => words(s).join(" "); return n(source).length >= 12 && n(reply).includes(n(source)); };

export function usedSources(reply: string, k: Knowledge): UsedSource[] {
  const out: UsedSource[] = [];
  const lower = reply.toLowerCase();

  for (const s of k.services) {
    const priceMentioned = s.priceCents !== null && lower.includes(formatMoney(s.priceCents, k.practice.currency).toLowerCase());
    if (lower.includes(s.name.toLowerCase()) && (priceMentioned || s.priceCents === null || lower.includes(s.name.toLowerCase()))) out.push({ kind: "service", label: s.name });
  }
  for (const f of k.faqs) if (quoted(reply, f.answer) || overlap(reply, f.answer) >= 0.7) out.push({ kind: "faq", label: f.question });
  for (const e of k.entries ?? []) if (quoted(reply, e.body) || overlap(reply, e.body) >= 0.7) out.push({ kind: "note", label: e.title });

  const policies: [string, string | null | undefined][] = [
    ["Cancellation policy", k.settings.cancellationPolicy], ["Deposit policy", k.settings.depositPolicy], ["Late arrival policy", k.settings.lateArrivalPolicy],
    ["Refund policy", k.settings.refundPolicy], ["Payment methods", k.settings.paymentMethods], ["Appointment preparation", k.settings.appointmentPreparation],
    ["Parking and directions", k.settings.parkingDirections], ["Booking instructions", k.settings.bookingInstructions],
  ];
  for (const [label, value] of policies) if (value && (quoted(reply, value) || overlap(reply, value) >= 0.7)) out.push({ kind: "policy", label });

  if (/opening hours are/i.test(reply)) out.push({ kind: "hours", label: "Opening hours" });
  if (k.practice.address && lower.includes(k.practice.address.toLowerCase().slice(0, 12))) out.push({ kind: "address", label: "Address" });

  const seen = new Set<string>();
  return out.filter((s) => { const key = `${s.kind}:${s.label}`; if (seen.has(key)) return false; seen.add(key); return true; });
}
