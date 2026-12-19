import dayjs from "dayjs";
import { fetchCalendarEvents } from "./calendarAgent";
import { CRM_TIMEOUT_MS, fetchCrmDeals } from "./crmAgent";
import { fetchEmailInsights } from "./emailAgent";
import { fetchIndustryNews } from "./newsAgent";
import { fetchSlackMessages } from "./slackAgent";
import { env } from "../config/env";
import {
  saveBriefingRecord,
  getOwnEmails,
  getUserProfile,
  getUserSettings,
  canSendAlertNow,
  filterNewAlertKeys,
  markItemsAlerted,
  updateBriefingDeliveryStatus
} from "../db/queries";
import { buildDealBriefs } from "../deals/buildDealBriefs";
import { classifyDealEmails, type EmailClassification, type MatchedEmail } from "../deals/classifyEmails";
import { createDealMatcher, emailDomain } from "../deals/matchDeals";
import { scorePriorities } from "../tasks/priorityScorer";
import { extractAndStoreTasks } from "../tasks/extractAndStore";
import { getTopOpenTasks } from "../tasks/taskStore";
import { writeBriefingScript } from "../voice/scriptWriter";
import { synthesizeSpeech } from "../voice/elevenLabs";
import { deliverBriefingCall } from "../voice/callDelivery";
import { BriefingPayload, CalendarEvent, EmailInsight } from "../types/briefing";
import { withFallback } from "../utils/timeouts";

/** External calls, replaceable in tests. */
const defaultDeps = {
  fetchEmailInsights,
  fetchCalendarEvents,
  fetchSlackMessages,
  fetchCrmDeals,
  fetchIndustryNews,
  classifyDealEmails,
  extractAndStoreTasks,
  writeBriefingScript,
  synthesizeSpeech,
  deliverBriefingCall
};
export type PipelineDeps = typeof defaultDeps;

async function getInternalDomains(userId: string): Promise<string[]> {
  const own = (await getOwnEmails(userId)).flatMap((email) => emailDomain(email) ?? []);
  return [...env.INTERNAL_EMAIL_DOMAINS, ...own];
}

/** Ids of the emails that no earlier watcher run has handled as a deal email, by alerting about them or ruling them out. */
async function findUncheckedEmails(userId: string, emails: EmailInsight[]): Promise<Set<string>> {
  const keysOf = ({ id }: EmailInsight) => [`deal-email:${id}`, `checked-email:${id}`];
  const unseen = new Set(await filterNewAlertKeys(userId, emails.flatMap(keysOf)));
  return new Set(emails.filter((email) => keysOf(email).every((key) => unseen.has(key))).map((email) => email.id));
}

export async function runBriefingPipeline(
  userId: string,
  mode: "morning" | "evening" | "weekly" | "alert" = "morning",
  deps: PipelineDeps = defaultDeps
): Promise<{ briefingId: string; script: string; audioUrl: string | null }> {
  if (mode === "alert") {
    const allowed = await canSendAlertNow(userId);
    if (!allowed) {
      return {
        briefingId: "rate-limited",
        script: "Alert skipped due to per-hour limit.",
        audioUrl: null
      };
    }
  }

  const settings = await getUserSettings(userId);
  const profile = await getUserProfile(userId);
  const failures: string[] = [];

  // Only emails and deals can be critical, so fetch those first. The urgency watcher
  // runs every 15 minutes for every user and must stop early when nothing new is urgent.
  const [emails, crmDeals] = await Promise.all([
    withFallback(() => deps.fetchEmailInsights(userId), [], "email-agent"),
    withFallback(() => deps.fetchCrmDeals(userId), [], "crm-agent", CRM_TIMEOUT_MS + 1_000)
  ]);

  const matcher = createDealMatcher(crmDeals, {
    internalDomains: crmDeals.length > 0 ? await getInternalDomains(userId) : []
  });
  const matchedEmails: MatchedEmail[] = [];
  const otherEmails: EmailInsight[] = [];
  for (const email of emails) {
    const deals = matcher.matchEmail(email);
    if (deals.length > 0) matchedEmails.push({ email, deals });
    else otherEmails.push(email);
  }
  const buildDeals = (
    toInclude: MatchedEmail[],
    classifications: Map<string, EmailClassification>,
    calendar: CalendarEvent[]
  ) =>
    buildDealBriefs({
      deals: crmDeals,
      matchedEmails: toInclude,
      classifications,
      calendar,
      matcher,
      valueThreshold: settings.dealValueThreshold,
      staleDays: env.DEAL_STALE_DAYS
    });

  const date = dayjs().format("dddd, MMMM D");
  let newAlertKeys: string[] = [];
  let payload: BriefingPayload;

  if (mode === "alert") {
    const unchecked = await findUncheckedEmails(userId, emails);
    const newEmails = matchedEmails.filter(({ email }) => unchecked.has(email.id));
    // A handled deal email can show up here when HubSpot is down or the deal has closed. Do not alert about it again.
    const newOtherEmails = otherEmails.filter((email) => unchecked.has(email.id));
    const classifications = newEmails.length > 0 ? await deps.classifyDealEmails(newEmails) : new Map();
    const deals = buildDeals(newEmails, classifications, []);
    const scored = scorePriorities(
      { deals, emails: newOtherEmails, calendar: [], slack: [] },
      settings.dealValueThreshold
    );
    const criticalKeys = scored.flatMap((item) => (item.priority === "CRITICAL" && item.key ? [item.key] : []));

    // Critical emails are marked once the user has heard about them. The rest are done now.
    const critical = new Set(criticalKeys);
    await markItemsAlerted(
      userId,
      newEmails.flatMap(({ email }) =>
        classifications.get(email.id)?.fromModel && !critical.has(`deal-email:${email.id}`)
          ? [`checked-email:${email.id}`]
          : []
      )
    );

    newAlertKeys = await filterNewAlertKeys(userId, criticalKeys);
    if (newAlertKeys.length === 0) {
      return {
        briefingId: "no-critical-items",
        script: "No new critical items found.",
        audioUrl: null
      };
    }

    // The call is only about what is new.
    const isNew = new Set(newAlertKeys);
    payload = {
      date,
      mode,
      deals: deals
        .map((brief) => ({
          ...brief,
          emails: brief.emails.filter((email) => isNew.has(`deal-email:${email.id}`)),
          goingCold: brief.goingCold && isNew.has(`crm:${brief.deal.id}`)
        }))
        .filter((brief) => brief.emails.length > 0 || brief.goingCold),
      emails: newOtherEmails.filter((email) => isNew.has(`email:${email.id}`)),
      calendar: [],
      slack: [],
      news: [],
      scoredItems: scored.filter((item) => item.key && isNew.has(item.key)),
      failures
    };
  } else {
    const [calendar, slack, news, classifications] = await Promise.all([
      withFallback(
        async () => deps.fetchCalendarEvents(userId, mode === "evening" ? "evening" : "morning"),
        [],
        "calendar-agent"
      ),
      withFallback(() => deps.fetchSlackMessages(userId), [], "slack-agent"),
      env.ENABLE_NEWS_AGENT
        ? withFallback(() => deps.fetchIndustryNews(settings.newsKeywords, settings.newsFeeds), [], "news-agent")
        : Promise.resolve([]),
      deps.classifyDealEmails(matchedEmails)
    ]);

    if (emails.length === 0) failures.push("Email source unavailable or empty.");
    if (calendar.length === 0) failures.push("Calendar source unavailable or empty.");

    await withFallback(() => deps.extractAndStoreTasks(userId, emails, slack), 0, "extract-and-store-tasks", 30_000);

    const deals = buildDeals(matchedEmails, classifications, calendar);
    payload = {
      date,
      mode,
      deals,
      emails: otherEmails,
      calendar: calendar.filter((event) => matcher.matchEvent(event).length === 0),
      slack,
      news,
      scoredItems: scorePriorities({ deals, emails: otherEmails, calendar, slack }, settings.dealValueThreshold),
      failures
    };
  }

  const script = await deps.writeBriefingScript(payload);
  const audioUrl = await withFallback(() => deps.synthesizeSpeech(script, profile?.elevenLabsVoiceId ?? undefined), null, "elevenlabs");

  const briefingId = await saveBriefingRecord({
    userId,
    mode,
    script,
    audioUrl: audioUrl ?? undefined
  });

  const topTasks = await getTopOpenTasks(userId, 3);
  if (profile?.phone) {
    const delivery = await deps.deliverBriefingCall(profile.phone, audioUrl, script, userId, briefingId, topTasks);
    const detail =
      delivery.status === "sms-fallback"
        ? "Call delivery failed; transcript sent by SMS fallback."
        : delivery.status === "skipped"
          ? "Voice delivery skipped because Twilio is not configured."
          : delivery.status === "failed"
            ? delivery.detail ?? "Voice and SMS delivery failed."
            : null;
    await updateBriefingDeliveryStatus({
      briefingId,
      status: delivery.status,
      detail
    });
    // Anything the user did not receive stays unmarked, so the next watcher run tries again.
    if (delivery.status === "delivered" || delivery.status === "sms-fallback") {
      await markItemsAlerted(userId, newAlertKeys);
    }
  } else {
    await updateBriefingDeliveryStatus({
      briefingId,
      status: "skipped",
      detail: "No phone number configured for this user."
    });
  }

  return { briefingId, script, audioUrl };
}
