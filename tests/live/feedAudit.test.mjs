/**
 * @fileoverview 11-Invariant Live Production Content QA Gate (`tests/live/feedAudit.test.mjs`).
 * Shares `auditSingleStory`, `findFeedPairwiseViolations`, and `evaluateQuarantineHealth`
 * from `src/scripts/engine/feedQualityGate.mjs` (Single Source of Truth) against the REAL built
 * CDN feed (`out/feeds/all.json`) and built static HTML (`out/index.html`) — zero mocks:
 *   1. World/European football routing (`כדורגל אירופי ועולמי` never empty, zero football in `global-stories`).
 *   2. Content-vs-Badge & Content-vs-Category consistency (blocks false UCL/Europa/PL badges & Euroleague/Israeli-bball mismatch).
 *   3. Zero betting odds promos or non-sports fluff (`isOffTopicOrPromo`).
 *   4. Strictly unique `story.id` and strictly <= 1 article per publisher per story card.
 *   5. Zero unmerged duplicate cards on the homepage (normalized headline Dice >= 0.45 & overlap >= 3).
 *   6. Intra-cluster content coherence (`canArticlesPotentiallyMerge` across every nested article pair).
 *   7. Lifecycle consistency (zero live/preview headlines on finished matches, zero >2.5h live tickers, zero superseded previews).
 *   8. Full factual grounding across every headline, summary, AND every TL;DR bullet (`verifyGroundedHebrewOutput`).
 *   9. Strict Hebrew script purity (zero CJK, Arabic, Cyrillic, glued Latin, or glued digits like "500ערי") & zero English-only copy.
 *  10. Editorial, image, depth bar (no roundups/match recaps in `כתבות עומק`), valid `articleKind` enum, and built UI checks.
 *  11. Core sports category representation, systemic quarantine health threshold (`<= 5` cards / `<= 15%`), and post-cron freshness (`ENFORCE_LIVE_FRESHNESS=1`).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  auditSingleStory,
  findFeedPairwiseViolations,
  evaluateQuarantineHealth,
} from "../../src/scripts/engine/feedQualityGate.mjs";
import { filterStoriesForView } from "../../src/lib/storyFilters.ts";

const OUT_FEED_PATH = process.env.FEED_AUDIT_PATH
  ? path.resolve(process.cwd(), process.env.FEED_AUDIT_PATH)
  : path.join(process.cwd(), "out/feeds/all.json");
const OUT_HTML_PATH = path.join(process.cwd(), "out/index.html");

function loadLiveOutFeed() {
  assert.equal(
    fs.existsSync(OUT_FEED_PATH),
    true,
    "Missing out/feeds/all.json — run live sync + `npm run build` before Live QA."
  );
  const parsed = JSON.parse(fs.readFileSync(OUT_FEED_PATH, "utf8"));
  assert.ok(
    Array.isArray(parsed?.stories) && parsed.stories.length >= 10,
    `Expected >= 10 live stories in out/feeds/all.json, got ${parsed?.stories?.length || 0}`
  );
  return parsed;
}

function collectInvariantViolations(stories, invariantNumber, now) {
  const messages = [];
  for (const s of stories) {
    const { violations } = auditSingleStory(s, { now });
    for (const v of violations) {
      if (v.invariant === invariantNumber) messages.push(v.message);
    }
  }
  return messages;
}

describe("Live Production Feed Quality Gate (out/feeds/all.json — 11 Real-Content Invariants)", () => {
  it("1. Routes all European/World football into uefa-tournaments so 'כדורגל אירופי ועולמי' is never empty", () => {
    const { generatedAt, stories } = loadLiveOutFeed();
    const refNow = generatedAt ? new Date(generatedAt).getTime() : Date.now();
    const misrouted = collectInvariantViolations(stories, 1, refNow);

    assert.deepEqual(
      misrouted,
      [],
      `Found football stories stranded in global-stories instead of uefa-tournaments: ${misrouted.join(" | ")}`
    );

    const worldFootballBreaking = filterStoriesForView(stories, "breaking", "uefa-tournaments", []);
    assert.ok(
      worldFootballBreaking.length > 0,
      "Expected 'כדורגל אירופי ועולמי' breaking tab to contain > 0 real stories"
    );
  });

  it("2. Enforces factual consistency between story text, competitionBadge, and category", () => {
    const { generatedAt, stories } = loadLiveOutFeed();
    const refNow = generatedAt ? new Date(generatedAt).getTime() : Date.now();
    const mismatches = collectInvariantViolations(stories, 2, refNow);

    assert.deepEqual(mismatches, [], `Badge/Category mismatches:\n${mismatches.join("\n")}`);
  });

  it("3. Contains zero betting odds promos, quizzes, or non-sports cultural fluff", () => {
    const { generatedAt, stories } = loadLiveOutFeed();
    const refNow = generatedAt ? new Date(generatedAt).getTime() : Date.now();
    const promos = collectInvariantViolations(stories, 3, refNow);

    assert.deepEqual(promos, [], `Betting/off-topic leaks found:\n${promos.join("\n")}`);
  });

  it("4. Enforces strictly unique story IDs and strictly at most 1 article per publisher inside every story card", () => {
    const { generatedAt, stories } = loadLiveOutFeed();
    const refNow = generatedAt ? new Date(generatedAt).getTime() : Date.now();
    const { duplicateStoryIds } = findFeedPairwiseViolations(stories);
    const duplicates = collectInvariantViolations(stories, 4, refNow);

    assert.deepEqual(
      duplicateStoryIds.map((d) => d.reason),
      [],
      `Colliding story IDs:\n${duplicateStoryIds.map((d) => d.reason).join("\n")}`
    );
    assert.deepEqual(duplicates, [], `Same-publisher duplicates:\n${duplicates.join("\n")}`);
  });

  it("5. Contains zero obvious unmerged duplicate cards or shadowing roundups on the homepage", () => {
    const { stories } = loadLiveOutFeed();
    const { duplicatePairs } = findFeedPairwiseViolations(stories);
    const potentialDups = duplicatePairs.map((p) => p.reason);

    assert.deepEqual(potentialDups, [], `Unmerged duplicate cards found:\n${potentialDups.join("\n")}`);
  });

  it("6. Maintains strict intra-cluster semantic/incident coherence across all merged articles", () => {
    const { generatedAt, stories } = loadLiveOutFeed();
    const refNow = generatedAt ? new Date(generatedAt).getTime() : Date.now();
    const incoherent = collectInvariantViolations(stories, 6, refNow);

    assert.deepEqual(incoherent, [], `Incoherent multi-article clusters:\n${incoherent.join("\n")}`);
  });

  it("7. Enforces event lifecycle consistency (no stale live/preview headlines on finished matches)", () => {
    const { generatedAt, stories } = loadLiveOutFeed();
    const refNow = generatedAt ? new Date(generatedAt).getTime() : Date.now();
    const perCardLifecycle = collectInvariantViolations(stories, 7, refNow);
    const { supersededPreMatches } = findFeedPairwiseViolations(stories);
    const lifecycleErrors = [...perCardLifecycle, ...supersededPreMatches.map((s) => s.reason)];

    assert.deepEqual(lifecycleErrors, [], `Lifecycle errors:\n${lifecycleErrors.join("\n")}`);
  });

  it("8. Enforces factual entity and scoreline grounding on every headline, summary, and TL;DR bullet", () => {
    const { generatedAt, stories } = loadLiveOutFeed();
    const refNow = generatedAt ? new Date(generatedAt).getTime() : Date.now();
    const ungrounded = collectInvariantViolations(stories, 8, refNow);

    assert.deepEqual(ungrounded, [], `Ungrounded outputs:\n${ungrounded.join("\n")}`);
  });

  it("9. Enforces strict Hebrew script purity (zero CJK/Arabic/Cyrillic/glued Latin) and zero English-only copy", () => {
    const { generatedAt, stories } = loadLiveOutFeed();
    const refNow = generatedAt ? new Date(generatedAt).getTime() : Date.now();
    const violations = collectInvariantViolations(stories, 9, refNow);

    assert.deepEqual(violations, [], `Hebrew script violations:\n${violations.join("\n")}`);
  });

  it("10. Enforces editorial clarity, valid hero images, strict Depth Bar (no roundups), and built UI cleanliness", () => {
    const { generatedAt, stories } = loadLiveOutFeed();
    const refNow = generatedAt ? new Date(generatedAt).getTime() : Date.now();
    const issues = collectInvariantViolations(stories, 10, refNow);

    assert.deepEqual(issues, [], `Editorial/Depth/Media issues:\n${issues.join("\n")}`);
    assert.ok(filterStoriesForView(stories, "breaking", "all", []).length > 0);
    assert.ok(filterStoriesForView(stories, "stories", "all", []).length > 0);

    if (fs.existsSync(OUT_HTML_PATH)) {
      const html = fs.readFileSync(OUT_HTML_PATH, "utf8");
      assert.equal(html.includes("Tier 1"), false, "Built UI HTML must never contain Tier 1 pills");
    }
  });

  it("11. Enforces core sports category representation, quarantine health, and post-cron wall-clock feed freshness", () => {
    const { generatedAt, stories, quarantineSummary } = loadLiveOutFeed();
    const categoriesPresent = new Set(stories.map((s) => s.category));
    assert.ok(categoriesPresent.has("uefa-tournaments"), "Feed must contain uefa-tournaments stories");
    assert.ok(categoriesPresent.has("israeli-football"), "Feed must contain israeli-football stories");
    assert.ok(categoriesPresent.has("nba"), "Feed must contain nba stories");

    const qCount = Number(quarantineSummary?.count || 0);
    const qHealth = evaluateQuarantineHealth({ acceptedCount: stories.length, quarantinedCount: qCount });
    assert.equal(qHealth.healthy, true, qHealth.reason || "Systemic quarantine health failure");

    if (process.env.ENFORCE_LIVE_FRESHNESS === "1") {
      const now = Date.now();
      const newestTs = Math.max(...stories.map((s) => Number(s.pubDateTimestamp || 0)));
      const genTs = generatedAt ? new Date(generatedAt).getTime() : newestTs;
      assert.ok(
        now - genTs <= 30 * 60 * 1000,
        `Post-cron feed snapshot is stale (generatedAt=${generatedAt})`
      );
      assert.ok(
        now - newestTs <= 6 * 3600 * 1000,
        `Newest story in live feed is >6h old (${Math.round((now - newestTs) / 3600000)}h)`
      );
    }
  });
});
