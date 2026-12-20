import { test } from "node:test";
import assert from "node:assert/strict";
import { buildIntegrationStatusRows } from "./status";

test("buildIntegrationStatusRows marks missing provider as not_connected", () => {
  const rows = buildIntegrationStatusRows([], ["google"]);
  assert.equal(rows[0]?.status, "not_connected");
  assert.equal(rows[0]?.requiresReconnect, false);
});

test("buildIntegrationStatusRows marks expired token without refresh token as reconnect_required", () => {
  const now = Date.parse("2026-03-22T12:00:00.000Z");
  const rows = buildIntegrationStatusRows(
    [
      {
        provider: "google",
        status: "connected",
        expiresAt: new Date("2026-03-22T11:00:00.000Z"),
        lastError: null,
        lastSyncedAt: new Date("2026-03-22T10:00:00.000Z"),
        hasRefreshToken: false
      }
    ],
    ["google"],
    now
  );
  assert.equal(rows[0]?.status, "reconnect_required");
  assert.equal(rows[0]?.connected, false);
  assert.equal(rows[0]?.requiresReconnect, true);
});

test("buildIntegrationStatusRows preserves healthy connected status", () => {
  const now = Date.parse("2026-03-22T12:00:00.000Z");
  const rows = buildIntegrationStatusRows(
    [
      {
        provider: "slack",
        status: "connected",
        expiresAt: null,
        lastError: null,
        lastSyncedAt: new Date("2026-03-22T11:30:00.000Z"),
        hasRefreshToken: false
      }
    ],
    ["slack"],
    now
  );
  assert.equal(rows[0]?.status, "connected");
  assert.equal(rows[0]?.connected, true);
  assert.equal(rows[0]?.requiresReconnect, false);
});

test("buildIntegrationStatusRows keeps an expired token connected when it can be refreshed", () => {
  const now = Date.parse("2026-03-22T12:00:00.000Z");
  const expired = {
    provider: "google",
    expiresAt: new Date("2026-03-22T11:00:00.000Z"),
    lastError: null,
    lastSyncedAt: null,
    hasRefreshToken: true
  };

  const [healthy] = buildIntegrationStatusRows([{ ...expired, status: "connected" }], ["google"], now);
  assert.equal(healthy.status, "connected");
  assert.equal(healthy.requiresReconnect, false);

  const [revoked] = buildIntegrationStatusRows([{ ...expired, status: "reconnect_required" }], ["google"], now);
  assert.equal(revoked.requiresReconnect, true);
});
