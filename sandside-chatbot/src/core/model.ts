import Anthropic from "@anthropic-ai/sdk";
import type { ModelClient, ModelRequest, ModelResponse, Usage } from "./types";

export const DEFAULT_MODEL = "claude-sonnet-5-5";

/**
 * Claude-klient för servern. API-nyckeln finns bara här och lämnar aldrig servern.
 */
export function createClaudeClient(apiKey: string, model: string = DEFAULT_MODEL, options: { timeoutMs?: number } = {}): ModelClient {
  const client = new Anthropic({ apiKey, timeout: options.timeoutMs ?? 45_000, maxRetries: 1 });

  return {
    async generate({ system, knowledge, messages }: ModelRequest): Promise<ModelResponse> {
      const response = await client.beta.messages.create({
        model,
        max_tokens: 4000,
        // Regler och kunskap är samma text mellan anrop. Med cachning kostar de
        // bara en bråkdel från och med andra frågan i ett samtal.
        system: [
          { type: "text", text: system },
          { type: "text", text: knowledge, cache_control: { type: "ephemeral" } },
        ],
        messages,
        // Kundtjänstfrågor är enkla. Låg effort ger snabba och billiga svar.
        output_config: { effort: "low" },
        // Om modellens säkerhetsfilter avböjer körs frågan om på en reservmodell.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
      });

      const usage: Usage = {
        inputTokens: response.usage.input_tokens,
        outputTokens: response.usage.output_tokens,
        cacheReadTokens: response.usage.cache_read_input_tokens ?? 0,
        cacheWriteTokens: response.usage.cache_creation_input_tokens ?? 0,
      };

      if (response.stop_reason === "refusal") return { kind: "refusal", usage };
      const text = response.content
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("");
      return { kind: "text", text, usage };
    },
  };
}
