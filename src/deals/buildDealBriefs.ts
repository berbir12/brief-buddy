import type { CalendarEvent, CrmDeal, DealBrief, DealEmail } from "../types/briefing";
import type { EmailClassification, MatchedEmail } from "./classifyEmails";
import type { DealMatcher } from "./matchDeals";

const CLOSING_SOON_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;

function isClosingSoon(closeDate: string | null, now: number): boolean {
  if (!closeDate) return false;
  const daysLeft = Math.floor(Date.parse(closeDate) / DAY_MS) - Math.floor(now / DAY_MS);
  return daysLeft >= 0 && daysLeft <= CLOSING_SOON_DAYS;
}

/** Lower comes first. Cold deals go near the end because there can be many of them. */
function rank(brief: DealBrief): number {
  if (brief.emails.some((email) => email.signal === "risk")) return 0;
  if (brief.meetings.length > 0) return 1;
  if (brief.emails.some((email) => email.signal !== "fyi")) return 2;
  return brief.goingCold ? 3 : 4;
}

/** The deals with something to say about them today, most pressing first. Emails without a classification are left out. */
export function buildDealBriefs(input: {
  deals: CrmDeal[];
  matchedEmails: MatchedEmail[];
  classifications: Map<string, EmailClassification>;
  calendar: CalendarEvent[];
  matcher: DealMatcher;
  valueThreshold: number;
  staleDays: number;
  now?: number;
}): DealBrief[] {
  const now = input.now ?? Date.now();
  const briefs = new Map<string, DealBrief>(
    input.deals.map((deal) => [
      deal.id,
      {
        deal,
        emails: [],
        meetings: [],
        goingCold: deal.daysSinceActivity >= input.staleDays && deal.value >= input.valueThreshold,
        closingSoon: isClosingSoon(deal.closeDate, now)
      }
    ])
  );

  for (const { email, deals } of input.matchedEmails) {
    const classification = input.classifications.get(email.id);
    if (!classification) continue;
    const dealEmail: DealEmail = { ...email, signal: classification.signal, reason: classification.reason };
    for (const deal of deals) briefs.get(deal.id)?.emails.push(dealEmail);
  }
  for (const event of input.calendar) {
    for (const deal of input.matcher.matchEvent(event)) briefs.get(deal.id)?.meetings.push(event);
  }

  return [...briefs.values()]
    .filter((brief) => brief.emails.length > 0 || brief.meetings.length > 0 || brief.goingCold || brief.closingSoon)
    .sort((a, b) => rank(a) - rank(b) || b.deal.value - a.deal.value);
}
