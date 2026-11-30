import OpenAI from "openai";
import { z } from "zod";
import { buildSystemMessage } from "../prompts";
import { aiResponseSchema, type AiProvider, type AiRequest } from "../types";

/**
 * Live provider: OpenAI chat completions with a strict JSON schema.
 *
 * STATUS: written to OpenAI's documented API and tested against a FAKED client only. It has never
 * been called with a real key. Privacy: only the practice's own information, the recent conversation
 * text and today's date are sent. The patient's phone number and profile name are never included.
 *
 * Deliberately omitted: temperature and token limit options, which some newer models reject.
 * The reply's length is bounded by our own validation instead.
 */
export interface ChatClient {
  chat: { completions: { create(params: Record<string, unknown>): Promise<{ choices: { message: { content: string | null; refusal?: string | null } }[] }> } };
}

/** JSON Schema for strict structured output, generated from the same zod schema we validate with. */
export const aiJsonSchema = (() => {
  const schema = z.toJSONSchema(aiResponseSchema) as Record<string, unknown>;
  delete schema.$schema;
  return schema;
})();

export class OpenAiProvider implements AiProvider {
  readonly name = "openai" as const;
  constructor(readonly model: string, private readonly client: ChatClient) {}

  static fromEnv(): OpenAiProvider {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) throw new Error("OPENAI_API_KEY is not set");
    const client = new OpenAI({ apiKey, timeout: 20_000, maxRetries: 1 }) as unknown as ChatClient;
    return new OpenAiProvider(process.env.OPENAI_MODEL || "gpt-4o-mini", client);
  }

  async generate(req: AiRequest): Promise<unknown> {
    const completion = await this.client.chat.completions.create({
      model: this.model,
      messages: [{ role: "system", content: buildSystemMessage(req) }, ...req.messages],
      response_format: { type: "json_schema", json_schema: { name: "receptionist_reply", strict: true, schema: aiJsonSchema } },
    });
    const message = completion.choices[0]?.message;
    if (!message?.content) throw new Error(message?.refusal ? "Model refused to answer" : "Model returned no content");
    return message.content; // JSON string, validated by the caller
  }
}
