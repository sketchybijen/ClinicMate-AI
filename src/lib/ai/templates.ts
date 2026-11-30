import { formatDateLong } from "./dates";
import { APPOINTMENT_SUBMITTED } from "./safety";
import type { CollectedFields } from "./types";

/** Questions asked while gathering an appointment request. Fixed wording so behaviour is predictable. */
export const QUESTIONS = {
  service: "Which treatment or appointment type would you like to request?",
  date: "What date would you prefer?",
  time: "And what time would suit you best?",
  name: "What name should I put the request under?",
} as const;

export type MissingField = keyof typeof QUESTIONS;
const ORDER: MissingField[] = ["service", "date", "time", "name"];

export function missingFields(c: CollectedFields): MissingField[] {
  const have: Record<MissingField, boolean> = { service: Boolean(c.service_name), date: Boolean(c.preferred_date), time: Boolean(c.preferred_time), name: Boolean(c.customer_name) };
  return ORDER.filter((f) => !have[f]);
}

export function isComplete(c: CollectedFields): boolean { return missingFields(c).length === 0; }

/** True when the text is one of our own questions, so the next patient message is probably the answer. */
export function isCollectionQuestion(text: string): boolean {
  return Object.values(QUESTIONS).some((q) => text.includes(q));
}

/** The reply sent when a request has been saved. Wording is fixed by us and never claims a booking. */
export function submittedReply(c: CollectedFields): string {
  const when = c.preferred_date ? formatDateLong(c.preferred_date) : "";
  return `Thanks, ${c.customer_name}. ${APPOINTMENT_SUBMITTED}\n\nRequest: ${c.service_name}, ${when}, ${c.preferred_time}.`;
}
