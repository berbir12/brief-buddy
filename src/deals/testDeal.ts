import type { CrmDeal } from "../types/briefing";

/** A deal for tests, with only the interesting fields spelled out. */
export function testDeal(overrides: Partial<CrmDeal> = {}): CrmDeal {
  return {
    id: "1",
    dealName: "Acme rollout",
    stage: "Proposal sent",
    stageProbability: 0.6,
    value: 25_000,
    closeDate: null,
    daysSinceActivity: 0,
    contacts: [{ name: "Jane Doe", email: "jane@acme.com" }],
    contactName: "Jane Doe",
    companyName: "Acme",
    companyDomains: ["acme.com"],
    ...overrides
  };
}
