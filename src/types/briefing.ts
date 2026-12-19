export type PriorityTier = "CRITICAL" | "HIGH" | "NORMAL" | "FYI";

export interface EmailInsight {
  id: string;
  sender: string;
  subject: string;
  summary: string;
  urgencyScore: number;
  requiresAction: boolean;
}

export interface CalendarEvent {
  title: string;
  time: string;
  attendees: string[];
  location: string | null;
  isExternal: boolean;
}

export interface SlackMessage {
  from: string;
  channel: string;
  message: string;
  urgencyScore: number;
}

export interface CrmDeal {
  id: string;
  dealName: string;
  stage: string;
  /** Between 0 and 1, or null when the pipeline does not define it. */
  stageProbability: number | null;
  value: number;
  closeDate: string | null;
  daysSinceActivity: number;
  contacts: Array<{ name: string; email: string | null }>;
  contactName: string;
  companyName: string | null;
  companyDomains: string[];
}

export type EmailSignal = "risk" | "buying_signal" | "needs_reply" | "fyi";

export interface DealEmail extends EmailInsight {
  signal: EmailSignal;
  /** One line saying why the email got this signal. */
  reason: string;
}

/** An open deal with everything worth saying about it today. */
export interface DealBrief {
  deal: CrmDeal;
  emails: DealEmail[];
  meetings: CalendarEvent[];
  goingCold: boolean;
  closingSoon: boolean;
}

export interface NewsHeadline {
  headline: string;
  summary: string;
  source: string;
}

export interface ScoredItem {
  source: "email" | "calendar" | "slack" | "crm" | "news";
  priority: PriorityTier;
  score: number;
  detail: string;
  /** Stable id of the source item, used to avoid alerting twice about it. */
  key?: string;
}

export interface BriefingPayload {
  date: string;
  mode: "morning" | "evening" | "weekly" | "alert";
  deals: DealBrief[];
  /** Emails that do not belong to a deal. */
  emails: EmailInsight[];
  /** Meetings that do not belong to a deal. */
  calendar: CalendarEvent[];
  slack: SlackMessage[];
  news: NewsHeadline[];
  scoredItems: ScoredItem[];
  failures: string[];
}
