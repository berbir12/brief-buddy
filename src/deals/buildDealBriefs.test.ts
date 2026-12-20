import { test } from "node:test";
import assert from "node:assert/strict";
import type { CrmDeal, EmailSignal } from "../types/briefing";
import { buildDealBriefs } from "./buildDealBriefs";
import { createDealMatcher } from "./matchDeals";
import { testDeal } from "./testDeal";

const NOW = Date.parse("2026-12-19T15:00:00Z");
const quiet = { contacts: [], companyDomains: [] };

function build(deals: CrmDeal[], emails: Array<[CrmDeal, EmailSignal]> = [], attendees: string[] = []) {
  const matchedEmails = emails.map(([deal], index) => ({
    email: { id: `m${index}`, sender: "", subject: "", summary: "", urgencyScore: 0, requiresAction: false },
    deals: [deal]
  }));
  return buildDealBriefs({
    deals,
    matchedEmails,
    classifications: new Map(emails.map(([, signal], i) => [`m${i}`, { signal, reason: "", fromModel: true }])),
    calendar: attendees.length ? [{ title: "Call", time: "", attendees, location: null, isExternal: true }] : [],
    matcher: createDealMatcher(deals),
    valueThreshold: 10_000,
    staleDays: 7,
    now: NOW
  });
}

test("leaves out deals with nothing to say about them", () => {
  assert.deepEqual(build([testDeal()]), []);
});

test("a deal goes cold at the stale limit and the value threshold", () => {
  const cold = (daysSinceActivity: number, value: number) => build([testDeal({ daysSinceActivity, value })])[0]?.goingCold;
  assert.equal(cold(7, 10_000), true);
  assert.equal(cold(6, 10_000), undefined);
  assert.equal(cold(7, 9_999), undefined);
});

for (const [closeDate, expected] of [
  ["2026-12-19T00:00:00.000Z", true],
  ["2027-01-02T23:00:00.000Z", true],
  ["2027-01-03T00:00:00.000Z", undefined],
  ["2026-12-18T23:59:00.000Z", undefined],
  [null, undefined]
] as const) {
  test(`close date ${closeDate} ${expected ? "is" : "is not"} closing soon`, () => {
    assert.equal(build([testDeal({ closeDate })])[0]?.closingSoon, expected);
  });
}

test("puts risks first, then meetings, replies, cold deals and the rest", () => {
  const closing = testDeal({ id: "closing", ...quiet, value: 900_000, closeDate: "2026-12-20T00:00:00.000Z" });
  const cold = testDeal({ id: "cold", ...quiet, value: 800_000, daysSinceActivity: 30 });
  const reply = testDeal({ id: "reply", ...quiet });
  const meeting = testDeal({ id: "meeting" });
  const risk = testDeal({ id: "risk", ...quiet });
  const briefs = build([closing, cold, reply, meeting, risk], [[reply, "needs_reply"], [risk, "risk"]], ["jane@acme.com"]);
  assert.deepEqual(briefs.map((brief) => brief.deal.id), ["risk", "meeting", "reply", "cold", "closing"]);
});
