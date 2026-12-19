import { Client } from "@hubspot/api-client";
import { CrmDeal } from "../types/briefing";
import { getIntegrationToken } from "../integrations/tokens";
import { withTimeout } from "../utils/timeouts";

const STAGES = new Set(["proposal sent", "negotiation", "closing"]);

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

export async function fetchCrmDeals(userId: string): Promise<CrmDeal[]> {
  const crmIntegration = await getIntegrationToken(userId, "crm");
  if (!crmIntegration) return [];

  try {
    return await withTimeout(
      (async () => {
        const client = new Client({ accessToken: crmIntegration.access_token });

        const pipelineResponse = await client.crm.pipelines.pipelinesApi.getAll("deals");
        const stageMap = new Map<string, string>();
        for (const pipeline of pipelineResponse.results ?? []) {
          for (const stage of pipeline.stages ?? []) {
            if (stage.id && stage.label) {
              stageMap.set(stage.id, stage.label.toLowerCase());
            }
          }
        }

        const page = await client.crm.deals.basicApi.getPage(100, undefined, [
          "dealname",
          "dealstage",
          "amount",
          "hs_lastactivitydate",
          "hs_lastmodifieddate"
        ]);
        const now = Date.now();

        return (page.results ?? [])
          .map((deal) => {
            const rawStage = deal.properties?.dealstage ?? "";
            const stage = (stageMap.get(rawStage) ?? rawStage).toLowerCase();
            const value = Number(deal.properties?.amount ?? 0);
            const daysSinceActivity = daysSince(
              [deal.properties?.hs_lastactivitydate, deal.properties?.hs_lastmodifieddate],
              now
            );
            return {
              id: deal.id,
              dealName: deal.properties?.dealname ?? "Unnamed deal",
              stage,
              value,
              contactName: "Unknown contact",
              daysSinceActivity
            };
          })
          .filter((d) => STAGES.has(d.stage));
      })(),
      10_000,
      "crm-agent"
    );
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (reason.includes("401") || reason.toLowerCase().includes("authentication")) {
      console.warn("[crm-agent] authentication failed; returning no deals.");
      return [];
    }
    throw error;
  }
}
