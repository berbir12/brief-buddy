import { CrmDeal } from "../types/briefing";
import { markIntegrationSyncFailure, markIntegrationSyncSuccess } from "../db/queries";
import { normalizeIntegrationError } from "../integrations/errors";
import { createHubspotClient, type HubspotClient, type HubspotObject } from "../integrations/hubspotClient";
import { getHubspotAccess } from "../integrations/tokens";
import { withFallback, withTimeout } from "../utils/timeouts";

export const MAX_OPEN_DEALS = 500;
export const CRM_TIMEOUT_MS = 25_000;
/** Enough to recognise who a rep is talking to, without reading a huge contact list. */
const MAX_CONTACTS_PER_DEAL = 25;

const DEAL_PROPERTIES = [
  "dealname",
  "dealstage",
  "pipeline",
  "amount",
  "closedate",
  "hs_lastactivitydate",
  "notes_last_contacted",
  "hs_lastmodifieddate"
];

/** HubSpot returns ISO 8601 strings, but older data and some endpoints use epoch milliseconds. */
export function parseHubspotDate(value: string | null | undefined): number | null {
  if (!value) return null;
  const time = /^\d+$/.test(value) ? Number(value) : Date.parse(value);
  return Number.isFinite(time) ? time : null;
}

/** Whole days since the first usable date; 0 when none of them can be read. */
export function daysSince(values: Array<string | null | undefined>, now = Date.now()): number {
  for (const value of values) {
    const time = parseHubspotDate(value);
    if (time !== null) return Math.max(0, Math.floor((now - time) / (24 * 60 * 60 * 1000)));
  }
  return 0;
}

/** Contacts or companies of every deal. Deals are still useful without them, so failures are not fatal. */
async function loadRelated(
  client: HubspotClient,
  type: "contacts" | "companies",
  dealIds: string[],
  properties: string[]
): Promise<Map<string, HubspotObject[]>> {
  return withFallback(
    async () => {
      const associations = await client.getDealAssociations(type, dealIds);
      for (const [dealId, ids] of associations) associations.set(dealId, ids.slice(0, MAX_CONTACTS_PER_DEAL));
      const objects = await client.readObjects(type, [...associations.values()].flat(), properties);
      return new Map(
        [...associations].map(([dealId, ids]) => [dealId, ids.flatMap((id) => objects.get(id) ?? [])])
      );
    },
    new Map<string, HubspotObject[]>(),
    `hubspot-${type}`
  );
}

/** Open deals with stage, contacts and companies. Covers every owner when `ownerId` is null. */
export async function loadOpenDeals(
  client: HubspotClient,
  ownerId: string | null,
  now = Date.now()
): Promise<CrmDeal[]> {
  const [pipelines, found] = await Promise.all([
    client.getDealPipelines(),
    client.searchOpenDeals(ownerId, DEAL_PROPERTIES, MAX_OPEN_DEALS)
  ]);
  const stages = new Map(pipelines.flatMap((p) => p.stages.map((stage) => [`${p.id}/${stage.id}`, stage] as const)));
  const stageOf = (deal: HubspotObject) => stages.get(`${deal.properties.pipeline}/${deal.properties.dealstage}`);

  const open = found.filter((deal) => stageOf(deal)?.metadata?.isClosed !== "true");
  if (open.length === 0) return [];

  const dealIds = open.map((deal) => deal.id);
  const [contactsByDeal, companiesByDeal] = await Promise.all([
    loadRelated(client, "contacts", dealIds, ["firstname", "lastname", "email"]),
    loadRelated(client, "companies", dealIds, ["name", "domain"])
  ]);

  return open.map((deal) => {
    const { properties } = deal;
    const stage = stageOf(deal);
    const probability = Number.parseFloat(stage?.metadata?.probability ?? "");
    const closeTime = parseHubspotDate(properties.closedate);
    const companies = companiesByDeal.get(deal.id) ?? [];
    const contacts = (contactsByDeal.get(deal.id) ?? []).map(({ properties: contact }) => {
      const email = contact.email?.trim().toLowerCase() || null;
      return { name: [contact.firstname, contact.lastname].filter(Boolean).join(" ") || email || "Unknown contact", email };
    });

    return {
      id: deal.id,
      dealName: properties.dealname || "Unnamed deal",
      stage: stage?.label ?? properties.dealstage ?? "Unknown stage",
      stageProbability: Number.isFinite(probability) ? probability : null,
      value: Number(properties.amount) || 0,
      closeDate: closeTime === null ? null : new Date(closeTime).toISOString(),
      daysSinceActivity: daysSince(
        [properties.hs_lastactivitydate, properties.notes_last_contacted, properties.hs_lastmodifieddate],
        now
      ),
      contacts,
      contactName: contacts[0]?.name ?? "Unknown contact",
      companyName: companies[0]?.properties.name || null,
      companyDomains: companies.flatMap((company) => company.properties.domain?.trim().toLowerCase() || [])
    };
  });
}

export async function fetchCrmDeals(userId: string): Promise<CrmDeal[]> {
  const access = await getHubspotAccess(userId);
  if (!access) return [];

  try {
    const deals = await withTimeout(
      loadOpenDeals(createHubspotClient(access.accessToken), access.ownerId),
      CRM_TIMEOUT_MS,
      "crm-agent"
    );
    await markIntegrationSyncSuccess(userId, "crm");
    return deals;
  } catch (error) {
    const normalized = normalizeIntegrationError("crm", error);
    await markIntegrationSyncFailure({
      userId,
      provider: "crm",
      error: normalized.message,
      requiresReconnect: normalized.requiresReconnect
    });
    throw error;
  }
}
