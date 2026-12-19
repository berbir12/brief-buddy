import { test } from "node:test";
import assert from "node:assert/strict";
import { envFlag } from "./envFlag";

test("envFlag reads false-like strings as false", () => {
  for (const value of ["false", "FALSE", "0", "no", "off"]) {
    assert.equal(envFlag(true).parse(value), false, value);
  }
});

test("envFlag reads true-like strings as true", () => {
  for (const value of ["true", "1", "yes", "on"]) {
    assert.equal(envFlag(false).parse(value), true, value);
  }
});

test("envFlag uses the default when unset or blank", () => {
  assert.equal(envFlag(true).parse(undefined), true);
  assert.equal(envFlag(false).parse(""), false);
});

test("envFlag rejects unrecognised values", () => {
  assert.equal(envFlag(false).safeParse("flase").success, false);
});
