import { test } from "node:test";
import assert from "node:assert/strict";
import { daysSince, parseHubspotDate } from "./crmAgent";

const NOW = Date.parse("2026-12-19T12:00:00.000Z");

test("parseHubspotDate reads ISO and epoch-millisecond strings", () => {
  const expected = Date.parse("2026-12-09T12:00:00.000Z");
  assert.equal(parseHubspotDate("2026-12-09T12:00:00.000Z"), expected);
  assert.equal(parseHubspotDate(String(expected)), expected);
});

test("parseHubspotDate returns null for missing or unreadable values", () => {
  for (const value of [null, undefined, "", "soon"]) assert.equal(parseHubspotDate(value), null);
});

test("daysSince counts whole days from the first usable date", () => {
  assert.equal(daysSince(["2026-12-09T12:00:00.000Z", "2026-12-18T12:00:00.000Z"], NOW), 10);
  assert.equal(daysSince(["", "2026-12-16T11:00:00.000Z"], NOW), 3);
});

test("daysSince treats unknown and future dates as no elapsed time", () => {
  assert.equal(daysSince([null, undefined], NOW), 0);
  assert.equal(daysSince(["2026-12-25T12:00:00.000Z"], NOW), 0);
});
