import { test } from "node:test";
import assert from "node:assert/strict";
import { testDeal } from "../deals/testDeal";
import { buildScriptPrompt } from "./scriptWriter";

test("hundreds of cold deals stay a short prompt that still says how many there are", () => {
  const deals = Array.from({ length: 500 }, (_, index) => ({
    deal: testDeal({ id: String(index) }),
    emails: [],
    meetings: [],
    goingCold: true,
    closingSoon: false
  }));
  const prompt = buildScriptPrompt({
    date: "Monday, December 21",
    mode: "morning",
    deals,
    emails: [],
    calendar: [],
    slack: [],
    news: [],
    scoredItems: [],
    failures: []
  });
  const parsed = JSON.parse(prompt);
  assert.equal(parsed.deals.length, 15);
  assert.equal(parsed.moreDealsGoingCold, 485);
  assert.ok(prompt.length < 10_000);
});
