import { afterEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import https from "node:https";
import { pool } from "../db/queries";
import { type PipelineDeps, runBriefingPipeline } from "./orchestrator";

const USER_ID = "00000000-0000-4000-8000-000000000000";

afterEach(() => mock.restoreAll());

/** Replaces Postgres: records every statement and gives the user a phone number. */
function stubDatabase(): string[] {
  const statements: string[] = [];
  mock.method(pool, "query", async (sql: string) => {
    statements.push(sql);
    const rows = /FROM users\s+WHERE id/.test(sql) ? [{ id: USER_ID, email: "rep@seller.test", phone: "+15551234567" }] : [];
    return { rows, rowCount: rows.length };
  });
  return statements;
}

function stubDeps(overrides: Partial<PipelineDeps> = {}): PipelineDeps {
  return {
    fetchEmailInsights: async () => [],
    fetchCalendarEvents: async () => [],
    fetchSlackMessages: async () => [],
    fetchCrmDeals: async () => [],
    fetchIndustryNews: async () => [],
    extractAndStoreTasks: async () => 0,
    writeBriefingScript: async () => "script",
    synthesizeSpeech: async () => null,
    deliverBriefingCall: async () => ({ status: "delivered" }),
    ...overrides
  };
}

const urgentEmail = {
  id: "m1",
  sender: "Jane <jane@acme.test>",
  subject: "Contract deadline today",
  summary: "Urgent",
  urgencyScore: 9,
  requiresAction: true
};

test("an alert check with nothing urgent makes no network calls and stores nothing", async () => {
  const statements = stubDatabase();
  const blockNetwork = () => {
    throw new Error("unexpected network call");
  };
  const calls = [
    mock.method(https, "get", blockNetwork),
    mock.method(https, "request", blockNetwork),
    mock.method(http, "get", blockNetwork),
    mock.method(http, "request", blockNetwork)
  ];

  const result = await runBriefingPipeline(USER_ID, "alert");

  assert.equal(result.briefingId, "no-critical-items");
  assert.equal(calls.reduce((total, call) => total + call.mock.callCount(), 0), 0);
  assert.equal(statements.some((sql) => /INSERT INTO/i.test(sql)), false);
});

for (const [status, marked] of [
  ["delivered", true],
  ["sms-fallback", true],
  ["failed", false],
  ["skipped", false]
] as const) {
  test(`a ${status} alert ${marked ? "marks" : "does not mark"} its items as alerted`, async () => {
    const statements = stubDatabase();
    await runBriefingPipeline(
      USER_ID,
      "alert",
      stubDeps({ fetchEmailInsights: async () => [urgentEmail], deliverBriefingCall: async () => ({ status }) })
    );

    const delivery = statements.findIndex((sql) => /UPDATE briefings/.test(sql));
    const mark = statements.findIndex((sql) => /INSERT INTO alerted_items/.test(sql));
    assert.notEqual(delivery, -1);
    assert.equal(mark > delivery, marked);
  });
}
