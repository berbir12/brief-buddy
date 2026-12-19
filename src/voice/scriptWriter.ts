import { generateText } from "../llm/client";
import { BriefingPayload } from "../types/briefing";
import { withFallback } from "../utils/timeouts";

const SYSTEM_PROMPT =
  "You are a personal executive assistant. Write a concise, warm, natural-sounding voice briefing script. " +
  "Use first-person address ('You have...'). Group by: greeting + date, critical alerts, today's schedule, top emails, CRM follow-ups, news, tasks for today, closing. " +
  "Keep total script under 90 seconds when read aloud (~220 words). Use short sentences. Add natural pauses with commas. " +
  "Do not use markdown or bullets, return plain spoken prose only.";

const SCRIPT_TIMEOUT_MS = 60_000;

function truncateToWordLimit(text: string, maxWords: number): string {
  const words = text.trim().split(/\s+/);
  if (words.length <= maxWords) return text.trim();
  return `${words.slice(0, maxWords).join(" ")}.`;
}

export async function writeBriefingScript(payload: BriefingPayload): Promise<string> {
  return withFallback(
    async () => {
      const script = await generateText({
        system: SYSTEM_PROMPT,
        prompt: JSON.stringify(payload),
        timeoutMs: 45_000,
        maxTokens: 800
      });
      return truncateToWordLimit(script, 250);
    },
    "Good morning. You have updates ready, but one or more data sources were unavailable. Please review your dashboard for details.",
    "script-writer",
    SCRIPT_TIMEOUT_MS
  );
}
