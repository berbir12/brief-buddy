import { env } from "../config/env";
import { withFallback } from "../utils/timeouts";
import { createHubspotClient, type FetchLike, hubspotRequest } from "./hubspotClient";

const TOKEN_PATH = "/oauth/2026-09/token";
const INTROSPECT_PATH = "/oauth/2026-09/token/introspect";

/** Read-only. Must match the scopes configured on the HubSpot app. */
const HUBSPOT_SCOPES = [
  "oauth",
  "crm.objects.deals.read",
  "crm.objects.contacts.read",
  "crm.objects.companies.read",
  "crm.objects.owners.read"
];

export interface HubspotOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface HubspotTokens {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: Date;
}

export interface HubspotAccountMeta {
  hubId: number | null;
  ownerId: string | null;
  userEmail: string | null;
}

export function getHubspotOAuthConfig(): HubspotOAuthConfig | null {
  if (!env.HUBSPOT_CLIENT_ID || !env.HUBSPOT_CLIENT_SECRET) return null;
  return {
    clientId: env.HUBSPOT_CLIENT_ID,
    clientSecret: env.HUBSPOT_CLIENT_SECRET,
    redirectUri: env.HUBSPOT_REDIRECT_URI || "http://localhost:3000/api/auth/hubspot/callback"
  };
}

export function buildHubspotAuthorizeUrl(config: HubspotOAuthConfig, state: string): string {
  const params = {
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    scope: HUBSPOT_SCOPES.join(" "),
    state
  };
  const query = Object.entries(params)
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join("&");
  return `https://app.hubspot.com/oauth/authorize?${query}`;
}

function postForm<T>(fetchImpl: FetchLike, path: string, fields: Record<string, string>): Promise<T> {
  return hubspotRequest<T>(fetchImpl, path, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString()
  });
}

async function requestTokens(
  config: HubspotOAuthConfig,
  grant: Record<string, string>,
  fetchImpl: FetchLike
): Promise<HubspotTokens> {
  const body = await postForm<{ access_token: string; refresh_token?: string; expires_in: number }>(
    fetchImpl,
    TOKEN_PATH,
    { ...grant, client_id: config.clientId, client_secret: config.clientSecret }
  );
  if (!body.access_token) throw new Error("HubSpot returned no access token");
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token ?? null,
    expiresAt: new Date(Date.now() + body.expires_in * 1000)
  };
}

export function refreshHubspotTokens(
  config: HubspotOAuthConfig,
  refreshToken: string,
  fetchImpl: FetchLike = fetch
): Promise<HubspotTokens> {
  return requestTokens(config, { grant_type: "refresh_token", refresh_token: refreshToken }, fetchImpl);
}

/**
 * Exchanges the callback code and works out which rep connected. Failing to identify
 * the rep is not fatal: without an owner id, briefings cover every open deal.
 */
export async function connectHubspotAccount(
  config: HubspotOAuthConfig,
  code: string,
  fetchImpl: FetchLike = fetch
): Promise<HubspotTokens & { accountMeta: HubspotAccountMeta }> {
  const tokens = await requestTokens(
    config,
    { grant_type: "authorization_code", code, redirect_uri: config.redirectUri },
    fetchImpl
  );

  const info = await withFallback(
    () =>
      postForm<{ user?: string; hub_id?: number }>(fetchImpl, INTROSPECT_PATH, {
        client_id: config.clientId,
        client_secret: config.clientSecret,
        token_type_hint: "access_token",
        token: tokens.accessToken
      }),
    {},
    "hubspot-token-info"
  );
  const userEmail = info.user ?? null;
  const ownerId = userEmail
    ? await withFallback(
        () => createHubspotClient(tokens.accessToken, fetchImpl).findOwnerId(userEmail),
        null,
        "hubspot-owner-lookup"
      )
    : null;

  return { ...tokens, accountMeta: { hubId: info.hub_id ?? null, ownerId, userEmail } };
}
