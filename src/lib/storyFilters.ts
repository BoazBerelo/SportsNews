/**
 * @fileoverview Client-side pure filtering and freshness guards for SportPulse stories.
 * Shared by React components (`page.tsx`) and automated UI QA tests.
 */

import type { SportCategory, Story } from "../types/story";

/** Maximum permitted publication age in milliseconds (72 hours / 3 days). */
export const MAX_STORY_AGE_MS = 72 * 3600 * 1000;

/** Maximum permitted age for in-progress live match tickers on the client (2.5 hours). */
export const MAX_LIVE_TICKER_AGE_MS = 2.5 * 3600 * 1000;

/** Supported bottom-tab views in the SportPulse main feed (defaults to `breaking`). */
export type FeedTab = "breaking" | "stories" | "saved";

/** Structured summary returned after a manual feed refresh attempt. */
export interface RefreshSummary {
  newCount: number;
  updatedCount: number;
  tone: "success" | "neutral" | "error";
  message: string;
}

/**
 * Format local clock time as `HH:MM` (24-hour) from a timestamp for crisp user feedback.
 */
function formatLocalClockTime(tsMs: number): string {
  const safeTs = Number.isFinite(tsMs) && tsMs > 0 ? tsMs : Date.now();
  const d = new Date(safeTs);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

/**
 * Summarize what changed after a manual refresh (new stories, updated clusters, up-to-date, or offline).
 * WHY: Makes manual refresh behavior explicit so users know immediately whether fresh articles arrived
 * or whether the feed was already synchronized in real time.
 * @param previousStories - Stories currently displayed prior to the refresh request.
 * @param nextStories - Fresh stories received from the server/CDN.
 * @param ok - True when at least one authoritative server/CDN response succeeded.
 * @param checkedAtMs - Completion timestamp in epoch ms.
 * @returns Structured RefreshSummary for the UI feedback toast.
 */
export function summarizeFeedRefresh(
  previousStories: Story[],
  nextStories: Story[],
  ok: boolean,
  checkedAtMs: number = Date.now()
): RefreshSummary {
  if (!ok) {
    return {
      newCount: 0,
      updatedCount: 0,
      tone: "error",
      message: "לא ניתן להתחבר לשרת כרגע · מוצג המידע השמור",
    };
  }

  const prevById = new Map<string, Story>();
  for (const st of Array.isArray(previousStories) ? previousStories : []) {
    if (st?.id) prevById.set(st.id, st);
  }

  let newCount = 0;
  let updatedCount = 0;
  for (const st of Array.isArray(nextStories) ? nextStories : []) {
    if (!st?.id) continue;
    const prev = prevById.get(st.id);
    if (!prev) {
      newCount += 1;
      continue;
    }
    const prevArts = prev.articles?.length || 0;
    const nextArts = st.articles?.length || 0;
    const prevTs = prev.pubDateTimestamp || 0;
    const nextTs = st.pubDateTimestamp || 0;
    if (prev.headline !== st.headline || prevArts !== nextArts || prevTs !== nextTs) {
      updatedCount += 1;
    }
  }

  const timeLabel = formatLocalClockTime(checkedAtMs);
  if (newCount === 1) {
    return {
      newCount,
      updatedCount,
      tone: "success",
      message: `נוספה כתבה חדשה אחת · עודכן ב־${timeLabel}`,
    };
  }
  if (newCount > 1) {
    return {
      newCount,
      updatedCount,
      tone: "success",
      message: `נוספו ${newCount} כתבות חדשות · עודכן ב־${timeLabel}`,
    };
  }
  if (updatedCount > 0) {
    return {
      newCount: 0,
      updatedCount,
      tone: "success",
      message:
        updatedCount === 1
          ? `עודכנה כתבה אחת · נבדק ב־${timeLabel}`
          : `עודכנו ${updatedCount} כתבות · נבדק ב־${timeLabel}`,
    };
  }

  return {
    newCount: 0,
    updatedCount: 0,
    tone: "neutral",
    message: `הפיד כבר מעודכן · נבדק ב־${timeLabel}`,
  };
}

/**
 * Determine whether a story represents an in-progress live match ticker.
 * WHY: A 90-minute match ticker ("דקה 6: ארסנל - מנ. סיטי 0:0") must expire automatically
 * even if scheduled background syncing is delayed.
 * @param story - Candidate story headline and lifecycle phase.
 * @returns True if the story is a live match ticker.
 */
export function isLiveTickerStory(story: Pick<Story, "eventPhase" | "headline">): boolean {
  if (!story) return false;
  if (story.eventPhase === "live") return true;
  return /^(?:חי(?=[\s:|\-]|$)|שידור חי|דקה \d+|מחצית|רבע \d+)/.test(
    String(story.headline || "").trim()
  );
}

/**
 * Compute dynamic Hebrew relative timestamp ("לפני X דק׳" / "לפני X שע׳") from `pubDateTimestamp`.
 * WHY: Prevents stale strings baked at scrape time (e.g. "לפני 10 דק׳") from being displayed hours later.
 * @param pubDateTimestamp - Story publication timestamp in epoch milliseconds.
 * @param fallback - Optional precomputed relative label used before client hydration or if timestamp is missing.
 * @param now - Current epoch timestamp in ms (null during SSR skips dynamic calculation).
 * @returns Human-readable relative Hebrew string.
 */
export function formatRelativeHebrewTime(
  pubDateTimestamp?: number,
  fallback?: string,
  now: number | null = Date.now()
): string {
  if (
    now === null ||
    typeof pubDateTimestamp !== "number" ||
    !Number.isFinite(pubDateTimestamp) ||
    pubDateTimestamp <= 0
  ) {
    return fallback || "עכשיו";
  }
  const diffMin = Math.max(0, Math.round((now - pubDateTimestamp) / 60000));
  if (diffMin < 3) return "עכשיו";
  if (diffMin < 60) return `לפני ${diffMin} דק׳`;
  if (diffMin < 1440) {
    const h = Math.round(diffMin / 60);
    return h === 1 ? "לפני שעה" : `לפני ${h} שע׳`;
  }
  const d = Math.round(diffMin / 1440);
  return d === 1 ? "לפני יום" : `לפני ${d} ימים`;
}

/**
 * Determine whether a story comes from live/real ingestion and is still within retention bounds.
 * WHY: Blocks legacy `story-*` seed/mock IDs, >3-day stories, and expired >2.5h live match tickers.
 * @param story - Candidate Story record from Firestore or local cache.
 * @param now - Current epoch timestamp in ms (injectable for deterministic testing).
 * @returns True if the story is authentic and fresh enough to render.
 */
export function isFreshRealStory(story: Story, now: number = Date.now()): boolean {
  if (!story || !story.id || story.id.startsWith("story-")) return false;
  if (typeof story.pubDateTimestamp === "number") {
    if (now - story.pubDateTimestamp > MAX_STORY_AGE_MS) {
      return false;
    }
    if (isLiveTickerStory(story) && now - story.pubDateTimestamp > MAX_LIVE_TICKER_AGE_MS) {
      return false;
    }
  }
  if (story.updatedAt && /לפני ([4-9]|\d{2,}) ימים/.test(story.updatedAt)) {
    return false;
  }
  return true;
}

/**
 * Filter live stories for the active bottom navigation tab, selected category, and saved IDs.
 * Handles missing optional fields safely.
 * @param stories - Array of fresh Story items.
 * @param currentTab - Active bottom navigation tab.
 * @param selectedCategory - Active horizontal category chip.
 * @param savedStoryIds - Story IDs saved by the user locally.
 * @returns Filtered Story list preserving original ranking order.
 */
export function filterStoriesForView(
  stories: Story[],
  currentTab: FeedTab,
  selectedCategory: SportCategory,
  savedStoryIds: string[]
): Story[] {
  const safeSaved = Array.isArray(savedStoryIds) ? savedStoryIds : [];
  return (Array.isArray(stories) ? stories : []).filter((story) => {
    if (currentTab === "breaking" && story.storyType !== "breaking") {
      return false;
    }
    if (currentTab === "stories" && story.storyType !== "story") {
      return false;
    }
    if (currentTab === "saved" && !safeSaved.includes(story.id)) {
      return false;
    }
    if (selectedCategory !== "all" && story.category !== selectedCategory) {
      return false;
    }
    return true;
  });
}
