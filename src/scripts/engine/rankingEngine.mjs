/**
 * @fileoverview League-Agnostic Feed Ranking Engine (`Universal Story Gravity` + `Diversity Cap`).
 * Ranks stories purely by independent source consensus, tier quality, recency/velocity,
 * editorial depth, and gentle language locale affinity — with ZERO hardcoded league or club boosts.
 */

import { getSourceMeta } from "./sourcesRegistry.mjs";

/**
 * Compute objective `Universal Story Gravity` for a clustered Story.
 * WHY: Avoids creator-bias hardcoding (e.g., artificially boosting specific European leagues
 * or teams above what readers actually engage with).
 * @param {object} story
 * @param {number} [now=Date.now()]
 * @returns {number}
 */
export function computeStoryGravity(story, now = Date.now()) {
  const articles = Array.isArray(story?.articles) ? story.articles : [];
  const independentCount =
    typeof story.independentSourceCount === "number"
      ? story.independentSourceCount
      : new Set(articles.map((a) => a.sourceId)).size;

  // 1. Source consensus (diminishing return above 5 so fresh single/dual-source news still breaks through)
  let score = 0;
  if (independentCount > 1) {
    score += 160 + Math.min(independentCount, 5) * 95;
  }

  // 2. Editorial source tier signal
  const tier1Count = articles.filter(
    (a) => (a.sourceTier || getSourceMeta(a.sourceId).tier) === "tier1"
  ).length;
  if (tier1Count >= 2) score += 90;
  else if (tier1Count === 1) score += 45;

  // 3. Editorial depth
  if (story.storyType === "story") {
    score += 110;
  }

  // 4. Gentle Hebrew locale boost (never tied to a fixed sport/league)
  if (articles.some((a) => a.sourceLang === "he")) {
    score += 55;
  }

  // 5. Real-time freshness boost + sharper breaking decay so yesterday's clusters never pin over new games
  const pubTs = story.pubDateTimestamp || now;
  const ageHours = Math.max(0, (now - pubTs) / 3600000);
  if (story.storyType !== "story") {
    if (ageHours <= 1.5) score += 120;
    else if (ageHours <= 3) score += 60;
    score -= ageHours * 38;
  } else {
    score -= ageHours * 10;
  }

  return Math.round(score);
}

/**
 * Apply Anti-Monoculture `Diversity Cap` to the top-N feed slots so no single
 * category dominates the default experience (essential for discovering implicit user interests).
 * @param {object[]} stories
 * @param {{ topN?: number, maxPerCategory?: number, now?: number }} [opts]
 * @returns {object[]}
 */
export function applyDiversityCap(
  stories,
  { topN = 10, maxPerCategory = 3, now = Date.now() } = {}
) {
  const scored = stories
    .map((s) => ({
      ...s,
      gravityScore: typeof s.gravityScore === "number" ? s.gravityScore : computeStoryGravity(s, now),
    }))
    .sort((a, b) => (b.gravityScore || 0) - (a.gravityScore || 0));

  const topSlots = [];
  const deferred = [];
  const catCounts = new Map();

  for (const story of scored) {
    if (topSlots.length < topN) {
      const cat = story.category || "global-stories";
      const used = catCounts.get(cat) || 0;
      if (used < maxPerCategory) {
        topSlots.push(story);
        catCounts.set(cat, used + 1);
      } else {
        deferred.push(story);
      }
    } else {
      deferred.push(story);
    }
  }

  return [...topSlots, ...deferred];
}

/** Core vertical categories guaranteed representation inside the 60-story published pool. */
export const CORE_FEED_CATEGORIES = [
  "uefa-tournaments",
  "israeli-football",
  "nba",
  "euroleague",
  "israeli-basketball",
];

/**
 * Guarantee minimum core-vertical representation inside the curated pool (`maxTotal = 60`)
 * without disturbing Top-N slots or overflowing the feed cap.
 * WHY: Pure gravity slicing can drop overnight US verticals (like NBA) past index 60 during
 * busy Sunday European/Israeli football windows, causing Live QA Invariant #11 failures even
 * though valid NBA clusters exist in `rankedStories`.
 * @param {object[]} rankedStories - Gravity-and-diversity ranked clusters.
 * @param {{ maxTotal?: number, requiredCategories?: string[], minPerCategory?: number, protectedTopN?: number }} [opts]
 * @returns {object[]} Balanced curated story pool of at most `maxTotal` stories.
 */
export function selectBalancedCuratedPool(
  rankedStories,
  {
    maxTotal = 60,
    requiredCategories = CORE_FEED_CATEGORIES,
    minPerCategory = 3,
    protectedTopN = 10,
  } = {}
) {
  if (!Array.isArray(rankedStories) || rankedStories.length <= maxTotal) {
    return Array.isArray(rankedStories) ? [...rankedStories] : [];
  }

  const selected = rankedStories.slice(0, maxTotal);
  const overflow = rankedStories.slice(maxTotal);
  const usedOverflowIndices = new Set();
  const requiredSet = new Set(requiredCategories);
  const counts = new Map();

  for (const st of selected) {
    const cat = st.category || "global-stories";
    counts.set(cat, (counts.get(cat) || 0) + 1);
  }

  for (const cat of requiredCategories) {
    while ((counts.get(cat) || 0) < minPerCategory) {
      const candIdx = overflow.findIndex(
        (st, idx) => !usedOverflowIndices.has(idx) && st.category === cat
      );
      if (candIdx === -1) break;

      // Prefer evicting from the lowest-ranked tail slot whose category exceeds `minPerCategory`
      let victimIdx = -1;
      let highestCount = minPerCategory;
      for (let idx = selected.length - 1; idx >= protectedTopN; idx--) {
        const vCat = selected[idx].category || "global-stories";
        const vCount = counts.get(vCat) || 0;
        if (vCount > highestCount) {
          highestCount = vCount;
          victimIdx = idx;
        }
      }

      // Fallback: evict from a non-required category with count > 1 without starving required verticals
      if (victimIdx === -1) {
        let fallbackBest = 1;
        for (let idx = selected.length - 1; idx >= protectedTopN; idx--) {
          const vCat = selected[idx].category || "global-stories";
          const vCount = counts.get(vCat) || 0;
          if (!requiredSet.has(vCat) && vCount > fallbackBest) {
            fallbackBest = vCount;
            victimIdx = idx;
          }
        }
      }

      if (victimIdx === -1) break;

      const [victim] = selected.splice(victimIdx, 1);
      const victimCat = victim.category || "global-stories";
      counts.set(victimCat, Math.max(0, (counts.get(victimCat) || 1) - 1));

      const promoted = overflow[candIdx];
      usedOverflowIndices.add(candIdx);
      selected.push(promoted);
      counts.set(cat, (counts.get(cat) || 0) + 1);
    }
  }

  return selected;
}
