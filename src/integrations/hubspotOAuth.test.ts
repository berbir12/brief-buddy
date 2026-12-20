import { test } from "node:test";
import assert from "node:assert/strict";
import type { FetchLike } from "./hubspotClient";
import { buildHubspotAuthorizeUrl, connectHubspotAccount, refreshHubspotTokens } from "./hubspotOAuth";
import { normalizeIntegrationError } from "./errors";

const config = { clientId: "client", clientSecret: "secret", redirectUri: "https://app.test/api/auth/hubspot/callback" };

type Reply = { status?: number; body: unknown };

function fakeFetch(replies: Record<string, Reply>) {
  const requests: Array<{ path: string; body: URLSearchParams }> = [];
  const fetchImpl: FetchLike = async (url, init) => {
    const { pathname } = new URL(url);
    requests.push({ path: pathname, body: new URLSearchParams(String(init?.body ?? "")) });
    const reply = replies[pathname] ?? { status: 404, body: {} };
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
  };
  return { fetchImpl, requests };
}

const tokenReply = { body: { access_token: "access", refresh_token: "refresh", expires_in: 1800 } };
const infoReply = { body: { active: true, user: "Rep@Seller.test", hub_id: 42 } };

test("the authorize URL asks for read-only scopes", () => {
  const url = new URL(buildHubspotAuthorizeUrl(config, "state-token"));
  assert.equal(url.origin + url.pathname, "https://app.hubspot.com/oauth/authorize");
  assert.equal(url.searchParams.get("redirect_uri"), config.redirectUri);
  assert.equal(url.searchParams.get("state"), "state-token");
  const scopes = url.searchParams.get("scope")!.split(" ");
  assert.equal(scopes.every((scope) => scope === "oauth" || scope.endsWith(".read")), true);
});

test("connecting stores the hub, owner and email of the rep", async () => {
  const { fetchImpl, requests } = fakeFetch({
    "/oauth/2026-09/token": tokenReply,
    "/oauth/2026-09/token/introspect": infoReply,
    "/crm/v3/owners/": { body: { results: [{ id: "7", email: "rep@seller.test" }] } }
  });
  const account = await connectHubspotAccount(config, "code", fetchImpl);
  assert.equal(account.accessToken, "access");
  assert.equal(account.refreshToken, "refresh");
  assert.deepEqual(account.accountMeta, { hubId: 42, ownerId: "7", userEmail: "Rep@Seller.test" });
  assert.equal(requests[0].body.get("grant_type"), "authorization_code");
  assert.equal(requests[0].body.get("redirect_uri"), config.redirectUri);
});

test("a failed owner lookup still connects", async () => {
  const { fetchImpl } = fakeFetch({
    "/oauth/2026-09/token": tokenReply,
    "/oauth/2026-09/token/introspect": infoReply,
    "/crm/v3/owners/": { status: 403, body: { category: "MISSING_SCOPES" } }
  });
  const account = await connectHubspotAccount(config, "code", fetchImpl);
  assert.deepEqual(account.accountMeta, { hubId: 42, ownerId: null, userEmail: "Rep@Seller.test" });
});

test("a rejected code fails the connection", async () => {
  const { fetchImpl } = fakeFetch({ "/oauth/2026-09/token": { status: 400, body: { error: "invalid_grant" } } });
  await assert.rejects(connectHubspotAccount(config, "code", fetchImpl), /invalid_grant/);
});

test("a revoked refresh token needs a reconnect, a network problem does not", async () => {
  const { fetchImpl } = fakeFetch({
    "/oauth/2026-09/token": { status: 400, body: { error: "invalid_grant", status: "BAD_REFRESH_TOKEN" } }
  });
  const error = await refreshHubspotTokens(config, "old", fetchImpl).catch((e: unknown) => e);
  assert.equal(normalizeIntegrationError("crm", error).requiresReconnect, true);
  assert.equal(normalizeIntegrationError("crm", new Error("The operation was aborted due to timeout")).requiresReconnect, false);
  assert.equal(normalizeIntegrationError("crm", new Error("HubSpot request failed (429): RATE_LIMITS")).requiresReconnect, false);
});
