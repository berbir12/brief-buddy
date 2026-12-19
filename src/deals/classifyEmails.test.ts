import { beforeEach, mock, test } from "node:test";
import assert from "node:assert/strict";
import type { generateObject } from "../llm/client";
import { classifyDealEmails } from "./classifyEmails";
import { testDeal } from "./testDeal";

beforeEach(() => void mock.method(console, "warn", () => {}));

const matched = [9, 5, 1].map((urgencyScore, index) => ({
  email: {
    id: `m${index}`,
    sender: "jane@acme.com",
    subject: "Hello",
    summary: "Text",
    urgencyScore,
    requiresAction: false
  },
  deals: [testDeal()]
}));

/** Stands in for the model and counts its calls. */
function fakeModel(answer: () => unknown) {
  return mock.fn(async () => answer()) as unknown as typeof generateObject & { mock: { callCount(): number } };
}

const signals = (result: Awaited<ReturnType<typeof classifyDealEmails>>) =>
  [...result].map(([id, { signal, fromModel }]) => [id, signal, fromModel]);

test("classifies all emails with one model call", async () => {
  const ask = fakeModel(() => ({
    emails: [
      { emailIndex: 2, signal: "risk", reason: " Asks to pause. " },
      { emailIndex: 0, signal: "fyi", reason: "Thanks." },
      { emailIndex: 1, signal: "buying_signal", reason: "Wants a contract." }
    ]
  }));
  const result = await classifyDealEmails(matched, ask);
  assert.equal(ask.mock.callCount(), 1);
  assert.deepEqual(signals(result), [["m0", "fyi", true], ["m1", "buying_signal", true], ["m2", "risk", true]]);
  assert.equal(result.get("m2")?.reason, "Asks to pause.");
});

test("uses the keyword score when the model fails", async () => {
  const ask = fakeModel(() => {
    throw new Error("overloaded");
  });
  assert.deepEqual(signals(await classifyDealEmails(matched, ask)), [
    ["m0", "risk", false],
    ["m1", "needs_reply", false],
    ["m2", "fyi", false]
  ]);
});

test("uses the keyword score for emails the model skipped, and ignores unknown ones", async () => {
  const ask = fakeModel(() => ({
    emails: [
      { emailIndex: 0, signal: "fyi", reason: "Thanks." },
      { emailIndex: 7, signal: "risk", reason: "Made up." }
    ]
  }));
  assert.deepEqual(signals(await classifyDealEmails(matched, ask)), [
    ["m0", "fyi", true],
    ["m1", "needs_reply", false],
    ["m2", "fyi", false]
  ]);
});

test("does not call the model without emails", async () => {
  const ask = fakeModel(() => ({ emails: [] }));
  assert.equal((await classifyDealEmails([], ask)).size, 0);
  assert.equal(ask.mock.callCount(), 0);
});
