import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDueDate } from "./taskExtractor";

test("parseDueDate keeps real calendar dates", () => {
  assert.equal(parseDueDate("2026-12-24"), "2026-12-24");
});

test("parseDueDate drops anything Postgres would reject", () => {
  for (const value of [null, "", "tomorrow", "2026-13-01", "2026-02-30"]) {
    assert.equal(parseDueDate(value), null, String(value));
  }
});
