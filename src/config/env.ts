import "dotenv/config";
import { z } from "zod";
import { resolveLlmProvider } from "../llm/provider";
import { envFlag } from "./envFlag";

const envSchema = z.object({
  NODE_ENV: z.string().default("development"),
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.string().min(1),
  DATABASE_SSL_MODE: z.enum(["disable", "require", "auto"]).default("auto"),
  REDIS_URL: z.string().min(1),
  JWT_SECRET: z.string().min(1),
  AUTH_RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().positive().default(900),
  AUTH_RATE_LIMIT_MAX_ATTEMPTS: z.coerce.number().int().positive().default(12),
  AUTH_REGISTER_RATE_LIMIT_MAX_ATTEMPTS: z.coerce.number().int().positive().default(6),
  AUTH_RATE_LIMIT_FAIL_OPEN: envFlag(false),
  AUTH_DEV_RETURN_VERIFICATION_TOKEN: envFlag(false),
  AUTH_DEV_LOG_VERIFICATION_LINK: envFlag(false),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().positive().optional(),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  EMAIL_FROM: z.string().optional(),
  ELEVENLABS_API_KEY: z.string().optional(),
  ELEVENLABS_VOICE_ID: z.string().optional(),
  BASE_URL: z.string().optional(),
  FRONTEND_URL: z.string().optional(),
  TWILIO_ACCOUNT_SID: z.string().optional(),
  TWILIO_AUTH_TOKEN: z.string().optional(),
  TWILIO_PHONE_NUMBER: z.string().optional(),
  // LLM providers: Claude when ANTHROPIC_API_KEY is set, otherwise Ollama.
  ANTHROPIC_API_KEY: z.string().optional(),
  ANTHROPIC_MODEL: z.string().default("").transform((value) => value.trim() || "claude-haiku-5-5"),
  OLLAMA_BASE_URL: z.string().optional(), // e.g. http://localhost:11434
  OLLAMA_MODEL: z.string().optional(),    // e.g. llama3.2
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GOOGLE_REDIRECT_URI: z.string().optional(),
  SLACK_CLIENT_ID: z.string().optional(),
  SLACK_CLIENT_SECRET: z.string().optional(),
  SLACK_REDIRECT_URI: z.string().optional(),
  HUBSPOT_CLIENT_ID: z.string().optional(),
  HUBSPOT_CLIENT_SECRET: z.string().optional(),
  HUBSPOT_REDIRECT_URI: z.string().optional(),
  // The rep's own company domains: never treated as a client's.
  INTERNAL_EMAIL_DOMAINS: z
    .string()
    .default("")
    .transform((value) => value.split(",").map((domain) => domain.trim()).filter(Boolean)),
  // Days without activity before a deal counts as going cold.
  DEAL_STALE_DAYS: z.coerce.number().int().positive().default(7),
  ENABLE_NEWS_AGENT: envFlag(false),
  AWS_S3_BUCKET: z.string().optional(),
  AWS_REGION: z.string().default("us-east-1"),
  AWS_ACCESS_KEY_ID: z.string().optional(),
  AWS_SECRET_ACCESS_KEY: z.string().optional()
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const missing = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
  throw new Error(`Invalid environment configuration:\n${missing.join("\n")}`);
}

function isHttpsUrl(value: string | undefined): boolean {
  if (!value) return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

if (parsed.data.NODE_ENV === "production") {
  if (!parsed.data.BASE_URL) {
    throw new Error("Invalid environment configuration:\nBASE_URL is required in production");
  }
  if (parsed.data.JWT_SECRET.length < 16 || parsed.data.JWT_SECRET === "change-me") {
    throw new Error("Invalid environment configuration:\nJWT_SECRET must be strong in production");
  }
  if (!isHttpsUrl(parsed.data.BASE_URL)) {
    throw new Error("Invalid environment configuration:\nBASE_URL must use https in production");
  }
  if (!parsed.data.FRONTEND_URL || !isHttpsUrl(parsed.data.FRONTEND_URL)) {
    throw new Error("Invalid environment configuration:\nFRONTEND_URL must use https in production");
  }
  if (!parsed.data.GOOGLE_REDIRECT_URI || !isHttpsUrl(parsed.data.GOOGLE_REDIRECT_URI)) {
    throw new Error("Invalid environment configuration:\nGOOGLE_REDIRECT_URI must use https in production");
  }
  if (!parsed.data.SLACK_REDIRECT_URI || !isHttpsUrl(parsed.data.SLACK_REDIRECT_URI)) {
    throw new Error("Invalid environment configuration:\nSLACK_REDIRECT_URI must use https in production");
  }
  if (parsed.data.HUBSPOT_CLIENT_ID && !isHttpsUrl(parsed.data.HUBSPOT_REDIRECT_URI)) {
    throw new Error("Invalid environment configuration:\nHUBSPOT_REDIRECT_URI must use https in production");
  }
  if (parsed.data.AUTH_DEV_LOG_VERIFICATION_LINK || parsed.data.AUTH_DEV_RETURN_VERIFICATION_TOKEN) {
    throw new Error("Invalid environment configuration:\nDisable AUTH_DEV_* flags in production");
  }
  if (!resolveLlmProvider(parsed.data)) {
    throw new Error("Invalid environment configuration:\nSet ANTHROPIC_API_KEY (or OLLAMA_BASE_URL) in production");
  }
}

export const env = parsed.data;
