import { mock, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import https from "node:https";
import { pool } from "../db/queries";
import { runBriefingPipeline } from "./orchestrator";

test("an alert check with nothing urgent makes no network calls and stores nothing", async () => {
  const statements: string[] = [];
  mock.method(pool, "query", async (sql: string) => {
    statements.push(sql);
    return { rows: [], rowCount: 0 };
  });
  const blockNetwork = () => {
    throw new Error("unexpected network call");
  };
  const calls = [
    mock.method(https, "get", blockNetwork),
    mock.method(https, "request", blockNetwork),
    mock.method(http, "get", blockNetwork),
    mock.method(http, "request", blockNetwork)
  ];

  const result = await runBriefingPipeline("00000000-0000-4000-8000-000000000000", "alert");

  assert.equal(result.briefingId, "no-critical-items");
  assert.equal(calls.reduce((total, call) => total + call.mock.callCount(), 0), 0);
  assert.equal(statements.some((sql) => /INSERT INTO/i.test(sql)), false);
});
