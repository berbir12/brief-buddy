import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveLlmProvider } from "./provider";

test("an Anthropic key selects Claude, even alongside Ollama", () => {
  assert.equal(
    resolveLlmProvider({ NODE_ENV: "production", ANTHROPIC_API_KEY: "k", OLLAMA_BASE_URL: "http://ollama:11434" }),
    "anthropic"
  );
});

test("local runs default to Ollama", () => {
  assert.equal(resolveLlmProvider({ NODE_ENV: "development", ANTHROPIC_API_KEY: "" }), "ollama");
});

test("production needs an explicitly configured provider", () => {
  assert.equal(resolveLlmProvider({ NODE_ENV: "production" }), null);
  assert.equal(resolveLlmProvider({ NODE_ENV: "production", OLLAMA_BASE_URL: "http://ollama:11434" }), "ollama");
});
