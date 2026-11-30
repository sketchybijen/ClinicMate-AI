import { renderKnowledge } from "../knowledge";
import type { AiRequest } from "../types";
import { PROMPT_VERSION, receptionistPromptV3 } from "./receptionist.v3";

/** The active prompt. Switch versions here; earlier versions live in git history. */
export const RECEPTIONIST_PROMPT = { version: PROMPT_VERSION, text: receptionistPromptV3 };

/** Full system message: rules + today's date + this practice's knowledge + what has been collected so far. */
export function buildSystemMessage(req: Pick<AiRequest, "systemPrompt" | "knowledge" | "collected" | "today">): string {
  return [
    req.systemPrompt,
    "",
    `TODAY (practice local date, time zone ${req.knowledge.practice.timezone}): ${req.today}`,
    "",
    "PRACTICE INFORMATION",
    renderKnowledge(req.knowledge),
    "",
    "APPOINTMENT DETAILS COLLECTED SO FAR (JSON):",
    JSON.stringify(req.collected),
  ].join("\n");
}
