import dayjs from "dayjs";
import { fetchCalendarEvents } from "./calendarAgent";
import { CRM_TIMEOUT_MS, fetchCrmDeals } from "./crmAgent";
import { fetchEmailInsights } from "./emailAgent";
import { fetchIndustryNews } from "./newsAgent";
import { fetchSlackMessages } from "./slackAgent";
import { env } from "../config/env";
import {
  saveBriefingRecord,
  getUserProfile,
  getUserSettings,
  canSendAlertNow,
  filterNewAlertKeys,
  markItemsAlerted,
  updateBriefingDeliveryStatus
} from "../db/queries";
import { scorePriorities } from "../tasks/priorityScorer";
import { extractAndStoreTasks } from "../tasks/extractAndStore";
import { getTopOpenTasks } from "../tasks/taskStore";
import { writeBriefingScript } from "../voice/scriptWriter";
import { synthesizeSpeech } from "../voice/elevenLabs";
import { deliverBriefingCall } from "../voice/callDelivery";
import { BriefingPayload } from "../types/briefing";
import { withFallback } from "../utils/timeouts";

/** External calls, replaceable in tests. */
const defaultDeps = {
  fetchEmailInsights,
  fetchCalendarEvents,
  fetchSlackMessages,
  fetchCrmDeals,
  fetchIndustryNews,
  extractAndStoreTasks,
  writeBriefingScript,
  synthesizeSpeech,
  deliverBriefingCall
};
export type PipelineDeps = typeof defaultDeps;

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
  // runs every 15 minutes for every user and must stop here when nothing new is urgent,
  // before the remaining fetches and the model calls.
  const [emails, crmDeals] = await Promise.all([
    withFallback(() => deps.fetchEmailInsights(userId), [], "email-agent"),
    withFallback(() => deps.fetchCrmDeals(userId), [], "crm-agent", CRM_TIMEOUT_MS + 1_000)
  ]);

  let newAlertKeys: string[] = [];
  if (mode === "alert") {
    const criticalKeys = scorePriorities({ emails, crmDeals, calendar: [], slack: [] }, settings.dealValueThreshold, 3)
      .filter((item) => item.priority === "CRITICAL")
      .flatMap((item) => (item.key ? [item.key] : []));
    newAlertKeys = await filterNewAlertKeys(userId, criticalKeys);
    if (newAlertKeys.length === 0) {
      return {
        briefingId: "no-critical-items",
        script: "No new critical items found.",
        audioUrl: null
      };
    }
  }

  const [calendar, slack, news] = await Promise.all([
    withFallback(
      async () => deps.fetchCalendarEvents(userId, mode === "evening" ? "evening" : "morning"),
      [],
      "calendar-agent"
    ),
    withFallback(() => deps.fetchSlackMessages(userId), [], "slack-agent"),
    env.ENABLE_NEWS_AGENT
      ? withFallback(() => deps.fetchIndustryNews(settings.newsKeywords, settings.newsFeeds), [], "news-agent")
      : Promise.resolve([])
  ]);

  if (emails.length === 0) failures.push("Email source unavailable or empty.");
  if (calendar.length === 0) failures.push("Calendar source unavailable or empty.");

  await withFallback(() => deps.extractAndStoreTasks(userId, emails, slack), 0, "extract-and-store-tasks", 30_000);

  const scoredItems = scorePriorities({ emails, calendar, slack, crmDeals }, settings.dealValueThreshold, 3);

  const payload: BriefingPayload = {
    date: dayjs().format("dddd, MMMM D"),
    mode,
    emails,
    calendar,
    slack,
    crmDeals,
    news,
    scoredItems,
    failures
  };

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
