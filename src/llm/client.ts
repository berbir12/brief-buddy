import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import axios from "axios";
import { z } from "zod";
import { env } from "../config/env";
import { resolveLlmProvider } from "./provider";

const ANTHROPIC_MODEL = "claude-opus-5-5";

const provider = resolveLlmProvider(env);
const anthropic = provider === "anthropic" ? new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 1 }) : null;

interface LlmRequest {
  system: string;
  prompt: string;
  timeoutMs: number;
}

function anthropicParams(request: LlmRequest) {
  return {
    model: ANTHROPIC_MODEL,
    max_tokens: 16000,
    system: request.system,
    messages: [{ role: "user" as const, content: request.prompt }],
    // If a safety classifier declines, the API retries on a suitable model.
    betas: ["server-side-fallback-2026-07-01" as const],
    fallbacks: "default" as const
  };
}

function assertComplete(stopReason: string | null): void {
  if (stopReason !== "end_turn") {
    throw new Error(`Claude stopped early: ${stopReason}`);
  }
}

async function askOllama(request: LlmRequest, format?: unknown): Promise<string> {
  const response = await axios.post(
    `${env.OLLAMA_BASE_URL || "http://localhost:11434"}/api/chat`,
    {
      model: env.OLLAMA_MODEL || "llama3.2",
      messages: [
        { role: "system", content: request.system },
        { role: "user", content: request.prompt }
      ],
      stream: false,
      ...(format ? { format } : {})
    },
    { timeout: request.timeoutMs }
  );
  const content: unknown = response.data?.message?.content;
  return typeof content === "string" ? content.trim() : "";
}

export async function generateText(request: LlmRequest): Promise<string> {
  let text: string;
  if (anthropic) {
    const response = await anthropic.beta.messages.create(
      { ...anthropicParams(request), output_config: { effort: "low" } },
      { timeout: request.timeoutMs }
    );
    assertComplete(response.stop_reason);
    text = response.content
      .map((block) => (block.type === "text" ? block.text : ""))
      .join("")
      .trim();
  } else {
    text = await askOllama(request);
  }
  if (!text) throw new Error("The language model returned no text");
  return text;
}

export async function generateObject<T extends z.ZodType>(request: LlmRequest, schema: T): Promise<z.infer<T>> {
  if (anthropic) {
    const response = await anthropic.beta.messages.parse(
      { ...anthropicParams(request), output_config: { effort: "low", format: betaZodOutputFormat(schema) } },
      { timeout: request.timeoutMs }
    );
    assertComplete(response.stop_reason);
    return schema.parse(response.parsed_output);
  }
  return schema.parse(JSON.parse(await askOllama(request, z.toJSONSchema(schema))));
}
