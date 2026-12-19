import { test } from "node:test";
import assert from "node:assert/strict";
import { testDeal } from "../deals/testDeal";
import type { DealBrief, EmailSignal } from "../types/briefing";
import { scorePriorities } from "./priorityScorer";

function brief(overrides: Partial<DealBrief> = {}): DealBrief {
  return { deal: testDeal(), emails: [], meetings: [], goingCold: false, closingSoon: false, ...overrides };
}

function email(signal: EmailSignal) {
  return { id: "m1", sender: "jane@acme.com", subject: "Hi", summary: "", urgencyScore: 9, requiresAction: true, signal, reason: "Why." };
}

const score = (...deals: DealBrief[]) =>
  scorePriorities({ deals, emails: [], calendar: [], slack: [] }, 25_000).map(({ priority, key }) => [priority, key]);

test("a risk email is critical from the value threshold up", () => {
  assert.deepEqual(score(brief({ emails: [email("risk")] })), [["CRITICAL", "deal-email:m1"]]);
  assert.deepEqual(score(brief({ deal: testDeal({ value: 24_999 }), emails: [email("risk")] })), [["HIGH", "deal-email:m1"]]);
});

test("other deal emails are never critical, whatever their keywords", () => {
  for (const signal of ["buying_signal", "needs_reply", "fyi"] as const) {
    assert.notEqual(score(brief({ emails: [email(signal)] }))[0][0], "CRITICAL");
  }
});

test("an email on several deals counts once, at its highest priority", () => {
  const small = brief({ deal: testDeal({ id: "2", value: 1 }), emails: [email("risk")] });
  assert.deepEqual(score(small, brief({ emails: [email("risk")] })), [["CRITICAL", "deal-email:m1"]]);
});

test("a client meeting is high, a cold deal critical and a deal closing soon is not critical", () => {
  const meeting = { title: "Call", time: "", attendees: [], location: null, isExternal: true };
  assert.deepEqual(score(brief({ meetings: [meeting] })), [["HIGH", undefined]]);
  assert.deepEqual(score(brief({ goingCold: true, closingSoon: true })), [["CRITICAL", "crm:1"]]);
  assert.deepEqual(score(brief({ closingSoon: true })), [["NORMAL", "crm:1"]]);
});
