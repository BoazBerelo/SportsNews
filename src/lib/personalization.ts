/**
 * @fileoverview Pure On-Device Personalization, Implicit Learning, Noise Filter,
 * Smart Backfill, and Spoiler Shield logic for SportPulse 2.1.
 * All functions are side-effect-free for deterministic UI rendering and Node unit testing.
 */

import type { Story } from "../types/story";
import type { CatalogEntity } from "./entityCatalog";

/** Supported display themes across Midnight Liquid Glass & Warm Editorial Glass. */
export type ThemeMode = "dark" | "light";

/** Feed density filter switching between full coverage and verified/deep highlights. */
export type NoiseFilterMode = "all" | "verified_or_deep";

/** Reason codes submitted via the Store-Safe Reader error report trigger. */
export type StoryReportReason = "duplicate" | "wrong_merge" | "wrong_tag";

/** Decaying implicit engagement record stored locally on the user's device. */
export interface ImplicitEntityRecord {
  /** Human-readable Hebrew label for subtle suggestion cards. */
  label: string;
  /** Accumulated weighted points prior to decay. */
  score: number;
  /** Epoch timestamp (ms) of the latest recorded engagement signal. */
  lastUpdated: number;
}

/** Local user personalization & viewing preferences (zero backend account required). */
export interface UserPreferences {
  /** Whether the 1-screen onboarding overlay has been completed or skipped. */
  onboardingCompleted: boolean;
  /** Followed canonical IDs from the normalized entity catalog. */
  followedIds: string[];
  /** Custom free-text keywords added to the user's Watchlist. */
  watchlistKeywords: string[];
  /** Feed noise filter setting ("all" vs "verified_or_deep"). */
  noiseFilter: NoiseFilterMode;
  /** Optional 12-hour score/outcome blur for recorded-game viewers. */
  spoilerShield: boolean;
  /** On-device implicit affinity scores keyed by entity ID. */
  implicitScores: Record<string, ImplicitEntityRecord>;
  /** Timestamps of dismissed implicit suggestions (snoozed for 30 days). */
  dismissedSuggestions: Record<string, number>;
}

/** Default balanced preferences when opening SportPulse for the first time. */
export const DEFAULT_USER_PREFERENCES: UserPreferences = {
  onboardingCompleted: false,
  followedIds: [],
  watchlistKeywords: [],
  noiseFilter: "all",
  spoilerShield: false,
  implicitScores: {},
  dismissedSuggestions: {},
};

const TWELVE_HOURS_MS = 12 * 3600 * 1000;
const HALF_LIFE_MS = 21 * 24 * 3600 * 1000;
const THIRTY_DAYS_MS = 30 * 24 * 3600 * 1000;
const SUGGESTION_THRESHOLD = 6;
const LEAGUE_WIDE_IDS = new Set(["nba_league", "champions_league", "euroleague_comp"]);

function buildStorySearchHaystack(story: Story): string {
  const keys = Array.isArray(story.entityKeys) ? story.entityKeys.join(" ") : "";
  return `${keys} ${story.competitionBadge || ""} ${story.headline || ""} ${story.summary || ""}`.toLowerCase();
}

function matchesTermCleanly(haystack: string, term: string): boolean {
  const clean = term.trim().toLowerCase();
  if (clean.length < 2) return false;
  if (/^[a-z0-9\s_-]+$/i.test(clean) && clean.length <= 5) {
    const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`\\b${escaped}\\b`, "i").test(haystack);
  }
  return haystack.includes(clean);
}

/**
 * Determine whether a story matches any of the user's followed catalog entities or custom
 * free-text Watchlist keywords.
 * @param {Story} story - Candidate story cluster.
 * @param {string[]} followedIds - Canonical entity IDs selected by the user.
 * @param {string[]} watchlistKeywords - Custom user Watchlist terms.
 * @param {CatalogEntity[]} [catalog=[]] - Normalized catalog lookup list.
 * @returns {boolean} True when the story matches at least one user interest.
 */
export function storyMatchesInterest(
  story: Story,
  followedIds: string[],
  watchlistKeywords: string[],
  catalog: CatalogEntity[] = []
): boolean {
  const hasEntities = Array.isArray(followedIds) && followedIds.length > 0;
  const hasKeywords = Array.isArray(watchlistKeywords) && watchlistKeywords.length > 0;
  if (!hasEntities && !hasKeywords) return false;

  const haystack = buildStorySearchHaystack(story);

  if (hasKeywords) {
    for (const kw of watchlistKeywords) {
      if (matchesTermCleanly(haystack, kw)) return true;
    }
  }

  if (hasEntities) {
    const entityMap = new Map(catalog.map((c) => [c.id, c]));
    for (const id of followedIds) {
      const entity = entityMap.get(id);
      if (!entity) {
        if (matchesTermCleanly(haystack, id.replace(/_/g, " ")) || haystack.includes(id.toLowerCase())) {
          return true;
        }
        continue;
      }
      if (LEAGUE_WIDE_IDS.has(entity.id) && story.category === entity.category) {
        return true;
      }
      if (entity.matchTerms.some((term) => matchesTermCleanly(haystack, term))) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Compute time-decayed implicit affinity score using a 21-day half-life so old binges
 * fade gracefully as a user's sports focus shifts.
 * @param {ImplicitEntityRecord} record
 * @param {number} [now=Date.now()]
 * @returns {number}
 */
export function computeDecayedScore(
  record: ImplicitEntityRecord,
  now: number = Date.now()
): number {
  if (!record || typeof record.score !== "number" || record.score <= 0) return 0;
  const elapsed = Math.max(0, now - (record.lastUpdated || now));
  const decayFactor = Math.pow(0.5, elapsed / HALF_LIFE_MS);
  return Number((record.score * decayFactor).toFixed(2));
}

/**
 * Record an on-device implicit engagement signal (e.g. +2 for >=15s read dwell, +4 for
 * bookmark/external source click, 0 for <3s clickbait bounces).
 * @param {Record<string, ImplicitEntityRecord>} scores
 * @param {string} entityId
 * @param {string} label
 * @param {number} points
 * @param {number} [now=Date.now()]
 * @returns {Record<string, ImplicitEntityRecord>} Updated score map.
 */
export function recordImplicitSignal(
  scores: Record<string, ImplicitEntityRecord>,
  entityId: string,
  label: string,
  points: number,
  now: number = Date.now()
): Record<string, ImplicitEntityRecord> {
  if (!entityId || !label || !Number.isFinite(points) || points <= 0) {
    return scores;
  }
  const existing = scores[entityId];
  const decayedPrev = existing ? computeDecayedScore(existing, now) : 0;
  return {
    ...scores,
    [entityId]: {
      label: existing?.label || label,
      score: Number((decayedPrev + points).toFixed(2)),
      lastUpdated: now,
    },
  };
}

/**
 * Infer followable catalog targets (or category fallback) from a story the user engaged with.
 * @param {Story} story
 * @param {CatalogEntity[]} [catalog=[]]
 * @returns {{ id: string; label: string }[]} Up to 2 clean candidate entities for implicit learning.
 */
export function detectStoryImplicitTargets(
  story: Story,
  catalog: CatalogEntity[] = []
): { id: string; label: string }[] {
  const haystack = buildStorySearchHaystack(story);
  const matches: { id: string; label: string }[] = [];

  for (const entity of catalog) {
    if (LEAGUE_WIDE_IDS.has(entity.id)) continue;
    if (entity.matchTerms.some((term) => matchesTermCleanly(haystack, term))) {
      matches.push({ id: entity.id, label: entity.labelHe });
      if (matches.length >= 2) break;
    }
  }

  return matches;
}

/**
 * Return the strongest unfollowed entity exceeding the 6-point weekly threshold that has not
 * been snoozed by the user within the last 30 days.
 * WHY: Avoids intrusive popups while letting passive users pin what they genuinely read.
 * @param {UserPreferences} prefs
 * @param {number} [now=Date.now()]
 * @returns {{ id: string; label: string; score: number } | null}
 */
export function getTopImplicitSuggestion(
  prefs: UserPreferences,
  now: number = Date.now()
): { id: string; label: string; score: number } | null {
  const followedSet = new Set(prefs.followedIds || []);
  let best: { id: string; label: string; score: number } | null = null;

  for (const [id, rec] of Object.entries(prefs.implicitScores || {})) {
    if (followedSet.has(id)) continue;
    const dismissedAt = prefs.dismissedSuggestions?.[id];
    if (dismissedAt && now - dismissedAt < THIRTY_DAYS_MS) continue;

    const decayed = computeDecayedScore(rec, now);
    if (decayed >= SUGGESTION_THRESHOLD && (!best || decayed > best.score)) {
      best = { id, label: rec.label, score: decayed };
    }
  }

  return best;
}

/**
 * Apply Noise Filter, Implicit Soft-Boost (when unpersonalized), or Personalized Split
 * with Smart Backfill so users who follow only 1 club never face an empty feed.
 * @param {Story[]} stories - Pre-filtered view stories.
 * @param {UserPreferences} prefs - User preferences object.
 * @param {CatalogEntity[]} [catalog=[]] - Normalized entity catalog.
 * @param {number} [now=Date.now()] - Epoch timestamp in ms.
 * @returns {{ primaryStories: Story[]; backfillStories: Story[]; isPersonalized: boolean }}
 */
export function applyPersonalizationAndBackfill(
  stories: Story[],
  prefs: UserPreferences,
  catalog: CatalogEntity[] = [],
  now: number = Date.now()
): { primaryStories: Story[]; backfillStories: Story[]; isPersonalized: boolean } {
  const list = Array.isArray(stories) ? stories : [];

  // 1. Optional Noise Filter ("verified_or_deep" drops uncorroborated single-source breaking flashes)
  const noiseFiltered =
    prefs.noiseFilter === "verified_or_deep"
      ? list.filter((st) => {
          const indepCount = st.independentSourceCount || st.articles?.length || 1;
          return st.storyType === "story" || indepCount >= 2;
        })
      : list;

  const hasFollowing =
    (prefs.followedIds?.length || 0) > 0 || (prefs.watchlistKeywords?.length || 0) > 0;

  if (!hasFollowing) {
    // Soft-boost stories matching decayed implicit engagement (>= 4 pts) slightly while keeping top balance
    const activeImplicitIds = Object.entries(prefs.implicitScores || {})
      .filter(([, rec]) => computeDecayedScore(rec, now) >= 4)
      .map(([id]) => id);

    if (activeImplicitIds.length === 0) {
      return { primaryStories: noiseFiltered, backfillStories: [], isPersonalized: false };
    }

    const boosted: Story[] = [];
    const rest: Story[] = [];
    for (const st of noiseFiltered) {
      if (storyMatchesInterest(st, activeImplicitIds, [], catalog)) {
        boosted.push(st);
      } else {
        rest.push(st);
      }
    }
    return {
      primaryStories: [...boosted, ...rest],
      backfillStories: [],
      isPersonalized: false,
    };
  }

  const primaryStories: Story[] = [];
  const backfillStories: Story[] = [];
  for (const st of noiseFiltered) {
    if (storyMatchesInterest(st, prefs.followedIds, prefs.watchlistKeywords, catalog)) {
      primaryStories.push(st);
    } else {
      backfillStories.push(st);
    }
  }

  return { primaryStories, backfillStories, isPersonalized: true };
}

const SPOILER_CUE_RX =
  /(?:\b\d{1,3}\s*[-:]\s*\d{1,3}\b|\d{1,3}:\d{1,3}|ניצח|הפסיד|הביס|גבר על|תיקו|סל ניצחון|על הבאזר|טריפל דאבל|נקודות|שערים|הדיח|עלה ל|\bwin\b|\bbeats?\b|\bdraw\b)/i;

/**
 * Determine whether a story likely contains recent match scores/outcomes (<= 12h old)
 * that should be frosted behind the opt-in Spoiler Shield.
 * @param {Story} story
 * @param {number} [now=Date.now()]
 * @returns {boolean}
 */
export function isRecentSpoilerCandidate(story: Story, now: number = Date.now()): boolean {
  if (!story) return false;
  if (
    typeof story.pubDateTimestamp === "number" &&
    now - story.pubDateTimestamp > TWELVE_HOURS_MS
  ) {
    return false;
  }
  const combined = `${story.headline || ""} ${story.summary || ""}`;
  return SPOILER_CUE_RX.test(combined);
}
