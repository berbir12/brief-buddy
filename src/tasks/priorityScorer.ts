import dayjs from "dayjs";
import {
  BriefingPayload,
  CalendarEvent,
  DealBrief,
  EmailInsight,
  ScoredItem,
  SlackMessage
} from "../types/briefing";

const EMAIL_SIGNAL_SCORES = {
  risk: ["HIGH", 8],
  buying_signal: ["HIGH", 7],
  needs_reply: ["NORMAL", 5],
  fyi: ["FYI", 1]
} as const;

function emailToScore(email: EmailInsight): ScoredItem {
  const priority = email.urgencyScore >= 8 ? "CRITICAL" : email.urgencyScore >= 6 ? "HIGH" : email.urgencyScore >= 3 ? "NORMAL" : "FYI";
  return {
    source: "email",
    priority,
    score: email.urgencyScore,
    detail: `${email.sender}: ${email.subject}`,
    key: `email:${email.id}`
  };
}

function dealToScores({ deal, emails, meetings, goingCold, closingSoon }: DealBrief, valueThreshold: number): ScoredItem[] {
  const name = `${deal.dealName} (${deal.stage})`;
  const scores = emails.map((email): ScoredItem => {
    const isCritical = email.signal === "risk" && deal.value >= valueThreshold;
    const [priority, score] = isCritical ? (["CRITICAL", 10] as const) : EMAIL_SIGNAL_SCORES[email.signal];
    return { source: "email", priority, score, detail: `${name}: ${email.reason}`, key: `deal-email:${email.id}` };
  });
  for (const meeting of meetings) {
    scores.push({ source: "calendar", priority: "HIGH", score: 8, detail: `${name}: meeting "${meeting.title}"` });
  }
  if (goingCold) {
    scores.push({
      source: "crm",
      priority: "CRITICAL",
      score: 10,
      detail: `${name}: no activity for ${deal.daysSinceActivity} days`,
      key: `crm:${deal.id}`
    });
  } else if (closingSoon) {
    const score = Math.min(9, Math.floor(deal.value / 5000));
    scores.push({
      source: "crm",
      priority: score >= 7 ? "HIGH" : "NORMAL",
      score,
      detail: `${name}: close date is near`,
      key: `crm:${deal.id}`
    });
  }
  return scores;
}

/** An email can belong to several deals. Keeps the first, so sort by score before calling this. */
function dropRepeatedKeys(items: ScoredItem[]): ScoredItem[] {
  const seen = new Set<string>();
  return items.filter(({ key }) => {
    if (!key) return true;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function calendarToScore(events: CalendarEvent[]): ScoredItem[] {
  if (events.length === 0) return [];
  const scores: ScoredItem[] = [];
  const nowPlusHour = dayjs().add(1, "hour");
  const firstTime = dayjs(events[0].time);
  if (firstTime.isValid() && firstTime.isBefore(nowPlusHour)) {
    scores.push({
      source: "calendar",
      priority: "HIGH",
      score: 8,
      detail: `First meeting starts soon: ${events[0].title}`
    });
  }
  for (let i = 0; i < events.length - 1; i += 1) {
    const current = dayjs(events[i].time);
    const next = dayjs(events[i + 1].time);
    if (current.isValid() && next.isValid() && next.diff(current, "minute") <= 45) {
      scores.push({
        source: "calendar",
        priority: "NORMAL",
        score: 5,
        detail: `Back-to-back meetings: ${events[i].title} and ${events[i + 1].title}`
      });
      break;
    }
  }
  return scores;
}

function slackToScore(msg: SlackMessage): ScoredItem {
  const highPriority = /owner|manager/i.test(msg.from) || msg.urgencyScore >= 7;
  return {
    source: "slack",
    priority: highPriority ? "HIGH" : "NORMAL",
    score: msg.urgencyScore,
    detail: `${msg.from} in ${msg.channel}`
  };
}

export function scorePriorities(
  data: Pick<BriefingPayload, "deals" | "emails" | "calendar" | "slack">,
  valueThreshold = 10000
): ScoredItem[] {
  const scored: ScoredItem[] = [
    ...data.emails.map(emailToScore),
    ...data.slack.map(slackToScore),
    ...data.deals.flatMap((brief) => dealToScores(brief, valueThreshold)),
    ...calendarToScore(data.calendar)
  ];

  return dropRepeatedKeys(scored.sort((a, b) => b.score - a.score));
}
