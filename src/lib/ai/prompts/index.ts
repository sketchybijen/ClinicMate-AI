import { renderKnowledge } from "../knowledge";
import type { AiRequest } from "../types";
import { PROMPT_VERSION, receptionistPromptV2 } from "./receptionist.v2";

/** The active prompt. Switch versions here; old versions stay in the repository. */
export const RECEPTIONIST_PROMPT = { version: PROMPT_VERSION, text: receptionistPromptV2 };

/** Full system message: rules + today's date + this salon's knowledge + what has been collected so far. */
export function buildSystemMessage(req: Pick<AiRequest, "systemPrompt" | "knowledge" | "collected" | "today">): string {
  return [
    req.systemPrompt,
    "",
    `TODAY (salon local date, time zone ${req.knowledge.salon.timezone}): ${req.today}`,
    "",
    "SALON INFORMATION",
    renderKnowledge(req.knowledge),
    "",
    "APPOINTMENT DETAILS COLLECTED SO FAR (JSON):",
    JSON.stringify(req.collected),
  ].join("\n");
}
