export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const HUBSPOT_API = "https://api.hubapi.com";
const REQUEST_TIMEOUT_MS = 10_000;

export class HubspotApiError extends Error {
  constructor(
    readonly status: number,
    detail: string
  ) {
    super(`HubSpot request failed (${status}): ${detail}`);
    this.name = "HubspotApiError";
  }
}

export async function hubspotRequest<T>(fetchImpl: FetchLike, path: string, init: RequestInit): Promise<T> {
  const response = await fetchImpl(`${HUBSPOT_API}${path}`, {
    ...init,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });
  const body = (await response.json().catch(() => null)) as
    | (T & { status?: string; error?: string; category?: string; message?: string })
    | null;
  if (!response.ok || !body) {
    const detail = [body?.error, body?.status, body?.category, body?.message].filter(Boolean).join(" ");
    throw new HubspotApiError(response.status, detail || "no details");
  }
  return body;
}

/** Read-only HubSpot CRM calls. `fetch` is injectable so tests need no network. */
export function createHubspotClient(accessToken: string, fetchImpl: FetchLike = fetch) {
  const headers = { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" };
  const get = <T>(path: string) => hubspotRequest<T>(fetchImpl, path, { method: "GET", headers });

  return {
    async findOwnerId(email: string): Promise<string | null> {
      const { results } = await get<{ results: Array<{ id: string; email?: string }> }>(
        `/crm/v3/owners/?email=${encodeURIComponent(email)}`
      );
      return results.find((owner) => owner.email?.toLowerCase() === email.toLowerCase())?.id ?? null;
    }
  };
}

export type HubspotClient = ReturnType<typeof createHubspotClient>;
