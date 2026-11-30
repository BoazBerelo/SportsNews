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
