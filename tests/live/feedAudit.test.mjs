/**
 * @fileoverview Live Production Feed QA Gate (`tests/live/feedAudit.test.mjs`).
 * Audits the REAL built CDN feed (`out/feeds/all.json`) — zero mocks — to catch
 * production regressions before anything reaches `main` or Firebase Hosting:
 *   1. World/European football never leaks into empty `global-stories` (`כדורגל אירופי ועולמי` populated).
 *   2. Zero duplicate publishers inside any single story card (`maxPerSource = 1`).
 *   3. Zero CJK / Arabic / Cyrillic / mid-word Latin script corruption in Hebrew output.
 *   4. Zero English-only headlines or summaries.
 *   5. Zero stale live tickers or pre-match previews inside finished match stories.
 *   6. Zero ghost-club or invented scoreline hallucinations (`verifyGroundedHebrewOutput`).
 *   7. Raised Depth Bar enforcement (>= 650 words minimum, both views non-empty).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { validateHebrewText } from "../../src/scripts/engine/validators.mjs";
import { verifyGroundedHebrewOutput } from "../../src/scripts/engine/synthesizeHebrew.mjs";
import { filterStoriesForView } from "../../src/lib/storyFilters.ts";

const OUT_FEED_PATH = path.join(process.cwd(), "out/feeds/all.json");
const WORLD_FOOTBALL_BADGES = new Set([
  "לה ליגה",
  "פרמייר ליג",
  "ליגת האלופות",
  "הליגה האירופית",
  "קונפרנס ליג",
  "סרייה A",
  "בונדסליגה",
  "גביע ליברטדורס",
  "MLS",
]);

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

describe("Live Production Feed Quality Gate (out/feeds/all.json — Zero Mocks)", () => {
  it("routes all European/World football into uefa-tournaments so 'כדורגל אירופי ועולמי' is never empty", () => {
    const { stories } = loadLiveOutFeed();
    const misrouted = stories
      .filter(
        (s) =>
          s.category === "global-stories" &&
          WORLD_FOOTBALL_BADGES.has(String(s.competitionBadge || "").trim())
      )
      .map((s) => `[${s.competitionBadge}] ${s.headline}`);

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

  it("enforces strictly unique story IDs and at most 1 article per publisher inside every story card", () => {
    const { stories } = loadLiveOutFeed();
    const seenStoryIds = new Set();
    const duplicateStoryIds = [];
    const duplicates = [];
    for (const s of stories) {
      if (seenStoryIds.has(s.id)) {
        duplicateStoryIds.push(`${s.id} (${s.headline})`);
      }
      seenStoryIds.add(s.id);

      const seen = new Set();
      for (const art of s.articles || []) {
        if (seen.has(art.sourceId)) {
          duplicates.push(`${s.id} duplicate ${art.sourceName} (${s.headline})`);
        }
        seen.add(art.sourceId);
      }
    }
    assert.deepEqual(
      duplicateStoryIds,
      [],
      `Colliding story IDs found: ${duplicateStoryIds.join(" | ")}`
    );
    assert.deepEqual(duplicates, [], `Same-publisher duplicates found: ${duplicates.join(" | ")}`);
  });

  it("passes strict Hebrew script purity (zero CJK, Arabic, Cyrillic, or glued Latin) and zero English-only copy", () => {
    const { stories } = loadLiveOutFeed();
    const violations = [];
    for (const s of stories) {
      for (const [field, text] of [
        ["headline", s.headline],
        ["summary", s.summary],
        ...(s.tldrBullets || []).map((b, idx) => [`tldrBullet[${idx}]`, b]),
      ]) {
        if (!/[\u0590-\u05ff]/.test(String(text || ""))) {
          violations.push(`${s.id}.${field} missing Hebrew characters: "${text}"`);
        }
        const check = validateHebrewText(text);
        if (!check.valid) {
          violations.push(`${s.id}.${field} script issue (${check.issues.join(", ")}): "${text}"`);
        }
      }
    }
    assert.deepEqual(violations, [], `Hebrew script violations:\n${violations.join("\n")}`);
  });

  it("rejects stale live/preview headlines inside finished matches and enforces grounding & depth thresholds", () => {
    const { generatedAt, stories } = loadLiveOutFeed();
    const refNow = generatedAt ? new Date(generatedAt).getTime() : Date.now();
    const failures = [];

    for (const s of stories) {
      if (s.eventPhase === "final_result") {
        if (/^(?:חי\b|דקה \d+)|\(מחצית|באה לטיול/.test(s.headline || "")) {
          failures.push(`${s.id} final_result kept stale headline: "${s.headline}"`);
        }
        const staleNested = (s.articles || []).filter(
          (a) => a.eventPhase === "live" || a.eventPhase === "pre_match"
        );
        if (staleNested.length > 0) {
          failures.push(`${s.id} final_result still holds ${staleNested.length} live/pre_match articles`);
        }
      }

      if (s.eventPhase === "live" && refNow - (s.pubDateTimestamp || 0) > 3 * 3600 * 1000) {
        failures.push(`${s.id} stale live ticker >3h old`);
      }

      const grounding = verifyGroundedHebrewOutput(
        `${s.headline} ${s.summary}`,
        s.articles || [],
        s.entityKeys || []
      );
      if (!grounding.grounded) {
        failures.push(`${s.id} failed grounding (${grounding.issues.join(", ")})`);
      }

      if (s.storyType === "story" && (s.wordCount || 0) < 650) {
        failures.push(`${s.id} deep story below 650w editorial floor (${s.wordCount}w)`);
      }
    }

    assert.deepEqual(failures, [], `Live lifecycle/grounding failures:\n${failures.join("\n")}`);
    assert.ok(filterStoriesForView(stories, "breaking", "all", []).length > 0);
    assert.ok(filterStoriesForView(stories, "stories", "all", []).length > 0);
  });
});
