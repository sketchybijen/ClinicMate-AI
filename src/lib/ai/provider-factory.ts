import { MockAiProvider } from "./providers/mock";
import { OpenAiProvider } from "./providers/openai";
import type { AiProvider } from "./types";

/**
 * Chooses the AI engine from configuration. Switching from mock to live is only AI_MODE=live
 * plus OPENAI_API_KEY; no code changes.
 *
 * In live mode a missing key does NOT silently fall back to the mock (that would answer real
 * customers with a pretend AI). It returns a provider that always fails, which the receptionist
 * turns into a safe holding message plus a handover, with the reason visible to staff.
 */
export type AiMode = "live" | "mock";
export const aiMode = (): AiMode => (process.env.AI_MODE === "live" ? "live" : "mock");

class UnavailableProvider implements AiProvider {
  readonly name = "openai" as const;
  readonly model = "unavailable";
  constructor(private readonly reason: string) {}
  async generate(): Promise<never> { throw new Error(this.reason); }
}

export function getAiProvider(): AiProvider {
  if (aiMode() === "mock") return new MockAiProvider();
  try {
    return OpenAiProvider.fromEnv();
  } catch (err) {
    return new UnavailableProvider(err instanceof Error ? err.message : "AI provider unavailable");
  }
}
