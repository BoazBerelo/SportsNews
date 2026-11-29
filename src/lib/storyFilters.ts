/**
 * @fileoverview Client-side pure filtering and freshness guards for SportPulse stories.
 * Shared by React components (`page.tsx`) and automated UI QA tests.
 */

import type { SportCategory, Story } from "../types/story";

/** Maximum permitted publication age in milliseconds (72 hours / 3 days). */
export const MAX_STORY_AGE_MS = 72 * 3600 * 1000;

/** Supported bottom-tab views in the SportPulse main feed (defaults to `breaking`). */
export type FeedTab = "breaking" | "stories" | "saved";

/**
 * Determine whether a story comes from live/real ingestion and is still within retention bounds.
 * WHY: Blocks legacy `story-*` seed/mock IDs and stale >3-day stories from ever rendering.
 * @param story - Candidate Story record from Firestore or local cache.
 * @param now - Current epoch timestamp in ms (injectable for deterministic testing).
 * @returns True if the story is authentic and fresh enough to render.
 */
export function isFreshRealStory(story: Story, now: number = Date.now()): boolean {
  if (!story || !story.id || story.id.startsWith("story-")) return false;
  if (
    typeof story.pubDateTimestamp === "number" &&
    now - story.pubDateTimestamp > MAX_STORY_AGE_MS
  ) {
    return false;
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
