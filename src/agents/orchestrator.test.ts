import { afterEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import https from "node:https";
import { pool } from "../db/queries";
import type { MatchedEmail } from "../deals/classifyEmails";
import { testDeal } from "../deals/testDeal";
import type { BriefingPayload, EmailSignal } from "../types/briefing";
import { type PipelineDeps, runBriefingPipeline } from "./orchestrator";

const USER_ID = "00000000-0000-4000-8000-000000000000";

afterEach(() => mock.restoreAll());

/** Replaces Postgres: records every statement, gives the user a phone number and remembers alerted items. */
function stubDatabase(alerted = new Set<string>()): string[] {
  const statements: string[] = [];
  mock.method(pool, "query", async (sql: string, params: unknown[] = []) => {
    statements.push(sql);
    if (/INSERT INTO alerted_items/.test(sql)) (params[1] as string[]).forEach((key) => alerted.add(key));
    const rows = /FROM alerted_items/.test(sql)
      ? (params[1] as string[]).filter((key) => alerted.has(key)).map((item_key) => ({ item_key }))
      : /FROM users\s+WHERE id/.test(sql)
        ? [{ id: USER_ID, email: "rep@seller.test", phone: "+15551234567" }]
        : [];
    return { rows, rowCount: rows.length };
  });
  return statements;
}

function classifyAs(signal: EmailSignal, matched: MatchedEmail[], fromModel = true) {
  return new Map(matched.map(({ email }) => [email.id, { signal, reason: `Looks like ${signal}.`, fromModel }]));
}

function stubDeps(overrides: Partial<PipelineDeps> = {}): PipelineDeps {
  return {
    fetchEmailInsights: async () => [],
    fetchCalendarEvents: async () => [],
    fetchSlackMessages: async () => [],
    fetchCrmDeals: async () => [],
    fetchIndustryNews: async () => [],
    classifyDealEmails: async (matched) => classifyAs("fyi", matched),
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

const deal = testDeal({ contacts: [{ name: "Jane", email: "jane@acme.test" }], companyDomains: ["acme.test"] });

/** Runs the pipeline and records what reached the model calls. */
async function run(mode: "morning" | "alert", overrides: Partial<PipelineDeps>, signal: EmailSignal = "fyi", fromModel = true) {
  const classified: string[][] = [];
  const payloads: BriefingPayload[] = [];
  const result = await runBriefingPipeline(
    USER_ID,
    mode,
    stubDeps({
      fetchCrmDeals: async () => [deal],
      classifyDealEmails: async (matched) => {
        classified.push(matched.map(({ email }) => email.id));
        return classifyAs(signal, matched, fromModel);
      },
      writeBriefingScript: async (payload) => {
        payloads.push(payload);
        return "script";
      },
      ...overrides
    })
  );
  return { result, classified, payload: payloads[0] };
}

const otherEmail = { ...urgentEmail, id: "m2", sender: "someone@elsewhere.test", urgencyScore: 3 };
const fetchBoth = { fetchEmailInsights: async () => [urgentEmail, otherEmail] };

test("a briefing groups emails and meetings by deal and leaves the rest separate", async () => {
  stubDatabase();
  const meeting = { title: "Acme call", time: "2026-12-21T10:00:00Z", attendees: ["jane@acme.test"], location: null, isExternal: true };
  const internal = { ...meeting, title: "Standup", attendees: ["rep@seller.test", "ann@seller.test"] };
  const { payload } = await run(
    "morning",
    { ...fetchBoth, fetchCalendarEvents: async () => [meeting, internal] },
    "risk"
  );

  assert.equal(payload.deals.length, 1);
  assert.deepEqual(payload.deals[0].emails.map((email) => [email.id, email.signal]), [["m1", "risk"]]);
  assert.deepEqual(payload.deals[0].meetings, [meeting]);
  assert.deepEqual(payload.emails, [otherEmail]);
  assert.deepEqual(payload.calendar, [internal]);
});

test("colleagues are not matched to a deal that lists the rep's own company", async () => {
  stubDatabase();
  const { payload, classified } = await run("morning", {
    fetchEmailInsights: async () => [{ ...urgentEmail, sender: "ann@seller.test" }],
    fetchCrmDeals: async () => [testDeal({ companyDomains: ["seller.test"] })]
  });
  assert.deepEqual(classified, [[]]);
  assert.equal(payload.emails.length, 1);
});

test("a risk email on a deal alerts once, about that email only, without the other fetches", async () => {
  const alerted = new Set<string>();
  stubDatabase(alerted);
  const unexpected = async () => {
    throw new Error("not needed for an alert");
  };
  const overrides = {
    ...fetchBoth,
    fetchCalendarEvents: mock.fn(unexpected),
    fetchSlackMessages: mock.fn(unexpected),
    extractAndStoreTasks: mock.fn(unexpected)
  };

  const first = await run("alert", overrides, "risk");
  assert.deepEqual(first.payload.deals[0].emails.map((email) => email.id), ["m1"]);
  assert.deepEqual(first.payload.emails, []);
  assert.deepEqual([...alerted], ["deal-email:m1"]);

  const second = await run("alert", overrides, "risk");
  assert.equal(second.result.briefingId, "no-critical-items");
  assert.deepEqual(second.classified, []);

  const withoutHubspot = await run("alert", { ...overrides, fetchCrmDeals: unexpected }, "risk");
  assert.equal(withoutHubspot.result.briefingId, "no-critical-items");

  for (const dep of [overrides.fetchCalendarEvents, overrides.fetchSlackMessages, overrides.extractAndStoreTasks]) {
    assert.equal(dep.mock.callCount(), 0);
  }
});

test("a harmless deal email is classified once, and urgent keywords in it do not alert", async () => {
  const alerted = new Set<string>();
  stubDatabase(alerted);
  const first = await run("alert", fetchBoth, "needs_reply");
  const second = await run("alert", fetchBoth, "needs_reply");
  assert.equal(first.result.briefingId, "no-critical-items");
  assert.deepEqual(first.classified, [["m1"]]);
  assert.deepEqual(second.classified, []);
  assert.deepEqual([...alerted], ["checked-email:m1"]);
});

test("an email the model could not classify is tried again on the next run", async () => {
  stubDatabase();
  await run("alert", fetchBoth, "fyi", false);
  const second = await run("alert", fetchBoth, "fyi", false);
  assert.deepEqual(second.classified, [["m1"]]);
});
