const PROVIDER_NAMES: Record<string, string> = { google: "Google", slack: "Slack", crm: "HubSpot" };

const ERROR_REASONS: Record<string, string> = {
  access_denied: "access was not granted.",
  not_configured: "it is not set up on this server yet.",
  invalid_state: "the link has expired. Please try again.",
  connection_failed: "something went wrong. Please try again.",
};

export interface OAuthResult {
  connected: boolean;
  message: string;
}

/**
 * Reads the outcome the API adds to the settings URL after an OAuth redirect, or null on a normal visit.
 * Anyone can craft such a link, so text from the URL is never shown as is.
 */
export function readOAuthResult(search: string): OAuthResult | null {
  const params = new URLSearchParams(search);
  const name = PROVIDER_NAMES[params.get("provider") ?? ""];
  if (!name) return null;

  const error = params.get("error");
  if (params.get("connected") === "1" && !error) return { connected: true, message: `${name} connected.` };
  return {
    connected: false,
    message: `Could not connect ${name}: ${ERROR_REASONS[error ?? ""] ?? ERROR_REASONS.connection_failed}`,
  };
}
