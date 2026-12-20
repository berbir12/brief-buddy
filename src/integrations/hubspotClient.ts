export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

const HUBSPOT_API = "https://api.hubapi.com";
const REQUEST_TIMEOUT_MS = 10_000;

const SEARCH_PAGE_SIZE = 200;
const ASSOCIATION_BATCH_SIZE = 1000;
const OBJECT_BATCH_SIZE = 100;

export interface HubspotObject {
  id: string;
  properties: Record<string, string | null | undefined>;
}

export interface HubspotStage {
  id: string;
  label: string;
  /** HubSpot sends these as strings, for example "0.2" and "false". */
  metadata?: { probability?: string; isClosed?: string };
}

export interface HubspotPipeline {
  id: string;
  label: string;
  stages: HubspotStage[];
}

function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += size) chunks.push(items.slice(start, start + size));
  return chunks;
}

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
  // HubSpot uses POST for searches and batch reads. Nothing here writes to the CRM.
  const query = <T>(path: string, body: unknown) =>
    hubspotRequest<T>(fetchImpl, path, { method: "POST", headers, body: JSON.stringify(body) });

  return {
    async findOwnerId(email: string): Promise<string | null> {
      const { results } = await get<{ results: Array<{ id: string; email?: string }> }>(
        `/crm/v3/owners/?email=${encodeURIComponent(email)}`
      );
      return results.find((owner) => owner.email?.toLowerCase() === email.toLowerCase())?.id ?? null;
    },

    /** Open deals, most recently changed first, limited to one owner when `ownerId` is given. */
    async searchOpenDeals(ownerId: string | null, properties: string[], maxResults: number): Promise<HubspotObject[]> {
      const filters = [{ propertyName: "hs_is_closed", operator: "EQ", value: "false" }];
      if (ownerId) filters.push({ propertyName: "hubspot_owner_id", operator: "EQ", value: ownerId });

      const deals: HubspotObject[] = [];
      let after: string | undefined;
      do {
        const page = await query<{ results: HubspotObject[]; paging?: { next?: { after?: string } } }>(
          "/crm/v3/objects/deals/search",
          {
            filterGroups: [{ filters }],
            sorts: [{ propertyName: "hs_lastmodifieddate", direction: "DESCENDING" }],
            properties,
            limit: Math.min(SEARCH_PAGE_SIZE, maxResults - deals.length),
            ...(after ? { after } : {})
          }
        );
        deals.push(...page.results);
        after = page.results.length > 0 ? page.paging?.next?.after : undefined;
      } while (after && deals.length < maxResults);
      return deals;
    },

    async getDealPipelines(): Promise<HubspotPipeline[]> {
      return (await get<{ results: HubspotPipeline[] }>("/crm/v3/pipelines/deals")).results;
    },

    /** Maps each deal id to the ids of its associated contacts or companies. */
    async getDealAssociations(to: "contacts" | "companies", dealIds: string[]): Promise<Map<string, string[]>> {
      const associated = new Map<string, string[]>();
      for (const ids of chunk(dealIds, ASSOCIATION_BATCH_SIZE)) {
        const { results } = await query<{
          results: Array<{ from: { id: string }; to: Array<{ toObjectId: string | number }> }>;
        }>(`/crm/v4/associations/deals/${to}/batch/read`, { inputs: ids.map((id) => ({ id })) });
        for (const row of results) {
          associated.set(String(row.from.id), row.to.map((target) => String(target.toObjectId)));
        }
      }
      return associated;
    },

    async readObjects(
      type: "contacts" | "companies",
      ids: string[],
      properties: string[]
    ): Promise<Map<string, HubspotObject>> {
      const objects = new Map<string, HubspotObject>();
      for (const batch of chunk([...new Set(ids)], OBJECT_BATCH_SIZE)) {
        const { results } = await query<{ results: HubspotObject[] }>(`/crm/v3/objects/${type}/batch/read`, {
          properties,
          propertiesWithHistory: [],
          inputs: batch.map((id) => ({ id }))
        });
        for (const object of results) objects.set(String(object.id), object);
      }
      return objects;
    }
  };
}

export type HubspotClient = ReturnType<typeof createHubspotClient>;
