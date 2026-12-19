import { test } from "node:test";
import assert from "node:assert/strict";
import { createHubspotClient, type FetchLike } from "../integrations/hubspotClient";
import { daysSince, loadOpenDeals, parseHubspotDate } from "./crmAgent";

const NOW = Date.parse("2026-12-19T12:00:00.000Z");

test("parseHubspotDate reads ISO and epoch-millisecond strings", () => {
  const expected = Date.parse("2026-12-09T12:00:00.000Z");
  assert.equal(parseHubspotDate("2026-12-09T12:00:00.000Z"), expected);
  assert.equal(parseHubspotDate(String(expected)), expected);
});

test("parseHubspotDate returns null for missing or unreadable values", () => {
  for (const value of [null, undefined, "", "soon"]) assert.equal(parseHubspotDate(value), null);
});

test("daysSince counts whole days from the first usable date", () => {
  assert.equal(daysSince(["2026-12-09T12:00:00.000Z", "2026-12-18T12:00:00.000Z"], NOW), 10);
  assert.equal(daysSince(["", "2026-12-16T11:00:00.000Z"], NOW), 3);
});

test("daysSince treats unknown and future dates as no elapsed time", () => {
  assert.equal(daysSince([null, undefined], NOW), 0);
  assert.equal(daysSince(["2026-12-25T12:00:00.000Z"], NOW), 0);
});

interface SearchBody {
  after?: string;
  limit: number;
  filterGroups: Array<{ filters: Array<{ propertyName: string; operator: string; value: string }> }>;
}

const PIPELINES = {
  results: [
    {
      id: "sales",
      label: "Sales",
      stages: [
        { id: "s1", label: "Proposal sent", metadata: { probability: "0.6", isClosed: "false" } },
        { id: "won", label: "Closed won", metadata: { probability: "1.0", isClosed: "true" } }
      ]
    }
  ]
};

function deal(id: string, properties: Record<string, string | null> = {}) {
  return {
    id,
    properties: {
      dealname: `Deal ${id}`,
      dealstage: "s1",
      pipeline: "sales",
      amount: "25000",
      closedate: "2026-12-30T00:00:00.000Z",
      hs_lastactivitydate: "2026-12-09T12:00:00.000Z",
      notes_last_contacted: null,
      hs_lastmodifieddate: "2026-12-18T12:00:00.000Z",
      ...properties
    }
  };
}

/** Serves fixture JSON by path. A reply can be a function of the request body. */
function fakeHubspot(replies: Record<string, unknown>) {
  const searches: SearchBody[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    const { pathname } = new URL(url);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if (pathname.endsWith("/deals/search")) searches.push(body);
    const reply = replies[pathname];
    if (reply === undefined) return new Response(JSON.stringify({ category: "MISSING_SCOPES" }), { status: 403 });
    return new Response(JSON.stringify(typeof reply === "function" ? reply(body) : reply));
  };
  return { client: createHubspotClient("token", fetchImpl), searches };
}

test("loadOpenDeals combines deals with stage, contacts and companies", async () => {
  const { client, searches } = fakeHubspot({
    "/crm/v3/pipelines/deals": PIPELINES,
    "/crm/v3/objects/deals/search": { results: [deal("1"), deal("2", { dealstage: "won" })] },
    "/crm/v4/associations/deals/contacts/batch/read": { results: [{ from: { id: "1" }, to: [{ toObjectId: 11 }, { toObjectId: 12 }] }] },
    "/crm/v4/associations/deals/companies/batch/read": { results: [{ from: { id: "1" }, to: [{ toObjectId: 21 }] }] },
    "/crm/v3/objects/contacts/batch/read": {
      results: [
        { id: "11", properties: { firstname: "Jane", lastname: "Doe", email: "Jane@Acme.com" } },
        { id: "12", properties: { firstname: null, lastname: null, email: null } }
      ]
    },
    "/crm/v3/objects/companies/batch/read": { results: [{ id: "21", properties: { name: "Acme", domain: "Acme.com" } }] }
  });

  assert.deepEqual(await loadOpenDeals(client, "7", NOW), [
    {
      id: "1",
      dealName: "Deal 1",
      stage: "Proposal sent",
      stageProbability: 0.6,
      value: 25000,
      closeDate: "2026-12-30T00:00:00.000Z",
      daysSinceActivity: 10,
      contacts: [
        { name: "Jane Doe", email: "jane@acme.com" },
        { name: "Unknown contact", email: null }
      ],
      contactName: "Jane Doe",
      companyName: "Acme",
      companyDomains: ["acme.com"]
    }
  ]);
  assert.deepEqual(searches[0].filterGroups[0].filters, [
    { propertyName: "hs_is_closed", operator: "EQ", value: "false" },
    { propertyName: "hubspot_owner_id", operator: "EQ", value: "7" }
  ]);
});

test("loadOpenDeals pages through results and stops at the cap", async () => {
  const { client, searches } = fakeHubspot({
    "/crm/v3/pipelines/deals": PIPELINES,
    "/crm/v3/objects/deals/search": ({ after = "0", limit }: SearchBody) => ({
      results: Array.from({ length: limit }, (_, i) => deal(String(Number(after) + i))),
      paging: { next: { after: String(Number(after) + limit) } }
    })
  });

  const deals = await loadOpenDeals(client, null, NOW);
  assert.equal(new Set(deals.map((d) => d.id)).size, 500);
  assert.deepEqual(searches.map(({ after, limit }) => [after, limit]), [[undefined, 200], ["200", 200], ["400", 100]]);
  assert.equal(searches[0].filterGroups[0].filters.length, 1, "no owner filter without an owner id");
});

test("loadOpenDeals keeps deals when contacts and companies cannot be read", async () => {
  const { client } = fakeHubspot({
    "/crm/v3/pipelines/deals": PIPELINES,
    "/crm/v3/objects/deals/search": { results: [deal("1", { amount: null, closedate: null, dealstage: "gone" })] }
  });
  const [only] = await loadOpenDeals(client, null, NOW);
  assert.equal(only.contactName, "Unknown contact");
  assert.equal(only.stage, "gone");
  assert.equal(only.stageProbability, null);
  assert.equal(only.value, 0);
  assert.equal(only.closeDate, null);
});
