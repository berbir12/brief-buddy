export type LlmProvider = "anthropic" | "ollama";

export interface LlmProviderConfig {
  NODE_ENV: string;
  ANTHROPIC_API_KEY?: string;
  OLLAMA_BASE_URL?: string;
}

/**
 * Claude is used whenever an API key is set, otherwise Ollama.
 * Returns null in production when neither is configured, because the
 * localhost Ollama default only makes sense on a developer machine.
 */
export function resolveLlmProvider(config: LlmProviderConfig): LlmProvider | null {
  if (config.ANTHROPIC_API_KEY) return "anthropic";
  if (config.OLLAMA_BASE_URL || config.NODE_ENV !== "production") return "ollama";
  return null;
}
