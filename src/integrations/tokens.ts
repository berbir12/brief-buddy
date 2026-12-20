import dayjs from "dayjs";
import { OAuth2Client } from "google-auth-library";
import { markIntegrationSyncFailure, pool } from "../db/queries";
import { env } from "../config/env";
import { normalizeIntegrationError } from "./errors";
import { getHubspotOAuthConfig, refreshHubspotTokens } from "./hubspotOAuth";

interface IntegrationRow {
  access_token: string;
  refresh_token: string | null;
  expires_at: Date | null;
  account_meta: { hubId?: number | null; ownerId?: string | null; userEmail?: string | null };
}

export async function getIntegrationToken(userId: string, provider: string): Promise<IntegrationRow | null> {
  const result = await pool.query<IntegrationRow>(
    `SELECT access_token, refresh_token, expires_at, account_meta
     FROM integrations
     WHERE user_id = $1 AND provider = $2`,
    [userId, provider]
  );
  return result.rows[0] ?? null;
}

export async function refreshGoogleTokenIfNeeded(userId: string): Promise<OAuth2Client | null> {
  const token = await getIntegrationToken(userId, "google");
  if (!token) return null;

  const client = new OAuth2Client(env.GOOGLE_CLIENT_ID, env.GOOGLE_CLIENT_SECRET);
  client.setCredentials({
    access_token: token.access_token,
    refresh_token: token.refresh_token ?? undefined,
    expiry_date: token.expires_at ? token.expires_at.getTime() : undefined
  });

  const needsRefresh = !token.expires_at || dayjs(token.expires_at).isBefore(dayjs().add(2, "minute"));

  if (needsRefresh && token.refresh_token) {
    try {
      const { credentials } = await client.refreshAccessToken();
      await pool.query(
        `UPDATE integrations
            SET access_token = $1,
                expires_at = $2,
                status = 'connected',
                last_error = NULL,
                updated_at = NOW()
          WHERE user_id = $3 AND provider = 'google'`,
        [credentials.access_token ?? token.access_token, credentials.expiry_date ? new Date(credentials.expiry_date) : null, userId]
      );
      client.setCredentials(credentials);
    } catch (error) {
      const normalized = normalizeIntegrationError("google", error);
      await markIntegrationSyncFailure({
        userId,
        provider: "google",
        error: normalized.message,
        requiresReconnect: normalized.requiresReconnect
      });
      return null;
    }
  }

  return client;
}

export interface HubspotAccess {
  accessToken: string;
  /** Null for private-app tokens and when the rep could not be identified. */
  ownerId: string | null;
}

/**
 * Returns a usable HubSpot token, or null when HubSpot is not connected or must be reconnected.
 * Private-app tokens have no expiry and are returned as they are.
 */
export async function getHubspotAccess(userId: string): Promise<HubspotAccess | null> {
  const token = await getIntegrationToken(userId, "crm");
  if (!token) return null;

  const ownerId = token.account_meta?.ownerId ?? null;
  const expiresSoon = token.expires_at !== null && dayjs(token.expires_at).isBefore(dayjs().add(2, "minute"));
  if (!expiresSoon) return { accessToken: token.access_token, ownerId };

  try {
    const config = getHubspotOAuthConfig();
    if (!config) throw new Error("HubSpot OAuth env vars not configured");
    if (!token.refresh_token) throw new Error("invalid_grant: no refresh token");

    const refreshed = await refreshHubspotTokens(config, token.refresh_token);
    await pool.query(
      `UPDATE integrations
          SET access_token = $2,
              refresh_token = COALESCE($3, refresh_token),
              expires_at = $4,
              status = 'connected',
              last_error = NULL,
              updated_at = NOW()
        WHERE user_id = $1 AND provider = 'crm'`,
      [userId, refreshed.accessToken, refreshed.refreshToken, refreshed.expiresAt]
    );
    return { accessToken: refreshed.accessToken, ownerId };
  } catch (error) {
    const normalized = normalizeIntegrationError("crm", error);
    await markIntegrationSyncFailure({
      userId,
      provider: "crm",
      error: normalized.message,
      requiresReconnect: normalized.requiresReconnect
    });
    return null;
  }
}
