import type { CalendarEvent, CrmDeal, EmailInsight } from "../types/briefing";

/** Shared mailbox providers: two people on the same domain have nothing to do with each other. */
const FREE_MAIL_DOMAINS = new Set([
  "aol.com",
  "fastmail.com",
  "gmail.com",
  "gmx.com",
  "gmx.de",
  "gmx.net",
  "googlemail.com",
  "hey.com",
  "hotmail.co.uk",
  "hotmail.com",
  "hotmail.fr",
  "icloud.com",
  "live.com",
  "mac.com",
  "mail.com",
  "me.com",
  "msn.com",
  "outlook.com",
  "pm.me",
  "proton.me",
  "protonmail.com",
  "qq.com",
  "web.de",
  "yahoo.co.uk",
  "yahoo.com",
  "yahoo.fr",
  "yandex.com",
  "ymail.com",
  "zoho.com"
]);

/** "Jane Doe <jane@acme.com>" → "jane@acme.com". The address in angle brackets wins over the display name. */
export function extractEmailAddress(value: string): string | null {
  const address = value.match(/<([^<>]*)>\s*$/)?.[1] ?? value;
  const match = address.trim().match(/^[^\s@<>"]+@[^\s@<>"]+$/);
  return match ? match[0].toLowerCase() : null;
}

export function emailDomain(address: string): string | null {
  return extractEmailAddress(address)?.split("@")[1] ?? null;
}

function normalizeDomain(domain: string): string {
  return domain
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/^www\./, "")
    .replace(/\/.*$/, "");
}

export interface DealMatcher {
  /** Deals the sender belongs to. Returns all of them when more than one fits. */
  matchEmail(email: Pick<EmailInsight, "sender">): CrmDeal[];
  /** Deals of anyone invited from outside the rep's company. */
  matchEvent(event: Pick<CalendarEvent, "attendees">): CrmDeal[];
}

export function createDealMatcher(deals: CrmDeal[], options: { internalDomains?: string[] } = {}): DealMatcher {
  const internalDomains = new Set((options.internalDomains ?? []).map(normalizeDomain).filter(Boolean));
  const byAddress = new Map<string, Set<CrmDeal>>();
  const byDomain = new Map<string, Set<CrmDeal>>();

  const add = (index: Map<string, Set<CrmDeal>>, key: string, deal: CrmDeal) => {
    const existing = index.get(key);
    if (existing) existing.add(deal);
    else index.set(key, new Set([deal]));
  };
  const addDomain = (domain: string, deal: CrmDeal) => {
    if (domain && !FREE_MAIL_DOMAINS.has(domain) && !internalDomains.has(domain)) add(byDomain, domain, deal);
  };

  for (const deal of deals) {
    for (const contact of deal.contacts) {
      const address = contact.email ? extractEmailAddress(contact.email) : null;
      if (!address) continue;
      add(byAddress, address, deal);
      addDomain(address.split("@")[1], deal);
    }
    for (const domain of deal.companyDomains) addDomain(normalizeDomain(domain), deal);
  }

  const matchAddress = (value: string): CrmDeal[] => {
    const address = extractEmailAddress(value);
    if (!address) return [];
    return [...(byAddress.get(address) ?? byDomain.get(address.split("@")[1]) ?? [])];
  };

  return {
    matchEmail: (email) => matchAddress(email.sender),
    matchEvent: (event) => {
      const external = event.attendees.filter((attendee) => !internalDomains.has(emailDomain(attendee) ?? ""));
      return [...new Set(external.flatMap(matchAddress))];
    }
  };
}
