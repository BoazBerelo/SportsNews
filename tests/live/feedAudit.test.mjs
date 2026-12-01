/**
 * @fileoverview 11-Invariant Live Production Content QA Gate (`tests/live/feedAudit.test.mjs`).
 * Audits the REAL built CDN feed (`out/feeds/all.json`) and built static HTML (`out/index.html`)
 * — zero mocks — covering every category, badge, clustering, grounding, lifecycle, and editorial
 * defect possible in production before anything reaches `main` or Firebase Hosting:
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
 *  11. Core sports category representation (`uefa-tournaments`, `israeli-football`, `nba`) and post-cron freshness gate (`ENFORCE_LIVE_FRESHNESS=1`).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { isOffTopicOrPromo, validateHebrewText } from "../../src/scripts/engine/validators.mjs";
import {
  detectEventPhase,
  detectExplicitCompetitionBadge,
  extractNormalizedContentTokens,
  hasBasketballScoreline,
  VALID_ARTICLE_KINDS,
} from "../../src/scripts/engine/extractEvent.mjs";
import {
  canArticlesPotentiallyMerge,
  isSameLiveMatch,
  isVagueHeadline,
  MAX_LIVE_TICKER_AGE_MS,
} from "../../src/scripts/engine/clusterEngine.mjs";
import { verifyGroundedHebrewOutput } from "../../src/scripts/engine/synthesizeHebrew.mjs";
import { filterStoriesForView } from "../../src/lib/storyFilters.ts";

const OUT_FEED_PATH = process.env.FEED_AUDIT_PATH
  ? path.resolve(process.cwd(), process.env.FEED_AUDIT_PATH)
  : path.join(process.cwd(), "out/feeds/all.json");
const OUT_HTML_PATH = path.join(process.cwd(), "out/index.html");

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
  "צ'מפיונשיפ",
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

describe("Live Production Feed Quality Gate (out/feeds/all.json — 11 Real-Content Invariants)", () => {
  it("1. Routes all European/World football into uefa-tournaments so 'כדורגל אירופי ועולמי' is never empty", () => {
    const { stories } = loadLiveOutFeed();
    const misrouted = stories
      .filter(
        (s) =>
          s.category === "global-stories" &&
          (WORLD_FOOTBALL_BADGES.has(String(s.competitionBadge || "").trim()) ||
            /ריאל מדריד|ברצלונה|מנצ'סטר יונייטד|מנצ'סטר סיטי|פרמייר ליג|לה ליגה|ליגת האלופות/.test(
              `${s.headline} ${s.summary}`
            ))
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

  it("2. Enforces factual consistency between story text, competitionBadge, and category", () => {
    const { stories } = loadLiveOutFeed();
    const mismatches = [];

    for (const s of stories) {
      const txt = `${s.headline} ${s.summary} ${(s.articles || []).map((a) => `${a.headline} ${a.excerpt || ""}`).join(" ")}`;
      const explicitBadge = detectExplicitCompetitionBadge(txt);

      if (
        s.competitionBadge === "ליגת האלופות" &&
        !/(?:ליגת האלופות|champions league|\bucl\b)/i.test(txt)
      ) {
        mismatches.push(`[FALSE UCL BADGE] ${s.id}: "${s.headline}"`);
      }
      if (
        s.competitionBadge === "הליגה האירופית" &&
        !/(?:ליגה האירופית|הליגה האירופית|europa league)/i.test(txt)
      ) {
        mismatches.push(`[FALSE EUROPA BADGE] ${s.id}: "${s.headline}"`);
      }
      if (
        s.competitionBadge === "פרמייר ליג" &&
        ["ליגת האלופות", "צ'מפיונשיפ", "גביע העולם"].includes(explicitBadge)
      ) {
        mismatches.push(`[WRONG PL BADGE OVER ${explicitBadge}] ${s.id}: "${s.headline}"`);
      }
      if (s.category === "nba") {
        const fullNbaEvidence = `${txt} ${s.originSourceName || ""} ${(s.articles || [])
          .map(
            (a) =>
              `${a.sourceName || ""} ${a.originalUrl || ""} ${(a.contentParagraphs || [])
                .slice(0, 3)
                .join(" ")}`
          )
          .join(" ")}`;
        const hasNbaSignal =
          /\bnba\b|\/nba\//i.test(fullNbaEvidence) ||
          (s.entityKeys || []).some((k) => k.startsWith("basketball:"));
        const hasFootballEntity = (s.entityKeys || []).some((k) => k.startsWith("football:"));
        if (
          hasFootballEntity ||
          /ליגת האלופות|champions league|\bucl\b/i.test(txt) ||
          (/כדורגל/i.test(txt) && !hasNbaSignal)
        ) {
          mismatches.push(`[FOOTBALL TAGGED AS NBA] ${s.id}: "${s.headline}"`);
        }
      }
      if (s.category === "israeli-basketball" && ["יורוליג", "יורוקאפ"].includes(s.competitionBadge)) {
        mismatches.push(`[EUROLEAGUE UNDER ISRAELI-BBALL] ${s.id}: "${s.headline}"`);
      }
      if (
        s.category === "uefa-tournaments" &&
        ["ליגת העל", "ליגה לאומית", "גביע המדינה", "נבחרת ישראל"].includes(s.competitionBadge)
      ) {
        mismatches.push(`[ISRAELI FOOTBALL UNDER WORLD FOOTBALL] ${s.id}: "${s.headline}" (${s.competitionBadge})`);
      }
      if (
        s.category === "israeli-football" &&
        [
          "גביע העולם",
          "פרמייר ליג",
          "לה ליגה",
          "סרייה A",
          "בונדסליגה",
          "צ'מפיונשיפ",
          "הגביע האנגלי",
        ].includes(s.competitionBadge) &&
        !/ישראל|israel/i.test(txt)
      ) {
        mismatches.push(`[FOREIGN FOOTBALL UNDER ISRAELI-FOOTBALL] ${s.id}: "${s.headline}" (${s.competitionBadge})`);
      }
      if (s.category === "global-stories" && s.competitionBadge === "NBA") {
        mismatches.push(`[NBA BADGE UNDER GLOBAL STORIES] ${s.id}: "${s.headline}"`);
      }
      if (
        ["israeli-football", "uefa-tournaments", "tottenham"].includes(s.category) &&
        hasBasketballScoreline(s.headline)
      ) {
        mismatches.push(`[BASKETBALL SCORELINE IN FOOTBALL (${s.category})] ${s.id}: "${s.headline}"`);
      }
    }

    assert.deepEqual(mismatches, [], `Badge/Category mismatches:\n${mismatches.join("\n")}`);
  });

  it("3. Contains zero betting odds promos, quizzes, or non-sports cultural fluff", () => {
    const { stories } = loadLiveOutFeed();
    const promos = stories
      .filter(
        (s) =>
          isOffTopicOrPromo(s.articles?.[0]?.originalUrl || "", `${s.headline} ${s.summary}`) ||
          (s.articles || []).some((a) =>
            isOffTopicOrPromo(a.originalUrl || "", `${a.headline} ${a.excerpt || ""}`)
          )
      )
      .map((s) => `${s.id}: "${s.headline}"`);

    assert.deepEqual(promos, [], `Betting/off-topic leaks found:\n${promos.join("\n")}`);
  });

  it("4. Enforces strictly unique story IDs and strictly at most 1 article per publisher inside every story card", () => {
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

    assert.deepEqual(duplicateStoryIds, [], `Colliding story IDs:\n${duplicateStoryIds.join("\n")}`);
    assert.deepEqual(duplicates, [], `Same-publisher duplicates:\n${duplicates.join("\n")}`);
  });

  it("5. Contains zero obvious unmerged duplicate cards or shadowing roundups on the homepage", () => {
    const { stories } = loadLiveOutFeed();
    const potentialDups = [];

    for (let i = 0; i < stories.length; i++) {
      for (let j = i + 1; j < stories.length; j++) {
        const a = stories[i];
        const b = stories[j];
        const tokA = new Set(extractNormalizedContentTokens(a.headline));
        const tokB = new Set(extractNormalizedContentTokens(b.headline));
        let ov = 0;
        for (const t of tokA) if (tokB.has(t)) ov++;
        const dice = tokA.size + tokB.size > 0 ? (2 * ov) / (tokA.size + tokB.size) : 0;

        if (a.category !== b.category) {
          if (ov >= 4 && dice >= 0.65) {
            potentialDups.push(
              `[cross-cat ${a.category}<=>${b.category} dice:${dice.toFixed(2)}, ov:${ov}] "${a.headline}" <==> "${b.headline}"`
            );
          }
          continue;
        }

        const roundupRx = /^(?:עדכוני\s+NBA|סיכום\s+(?:הלילה|משחקי)|NBA buzz)/i;
        const eitherRoundup =
          a.articleKind === "roundup_multi_event" ||
          b.articleKind === "roundup_multi_event" ||
          roundupRx.test(a.headline) ||
          roundupRx.test(b.headline);
        const sameSubEvent = (a.subEventType || "general_news") === (b.subEventType || "general_news");
        if (
          isSameLiveMatch(a, b) ||
          ov >= 4 ||
          ((eitherRoundup || sameSubEvent) && ov >= 3 && dice >= 0.45)
        ) {
          potentialDups.push(`[dice:${dice.toFixed(2)}, ov:${ov}] "${a.headline}" <==> "${b.headline}"`);
        }
      }
    }

    assert.deepEqual(potentialDups, [], `Unmerged duplicate cards found:\n${potentialDups.join("\n")}`);
  });

  it("6. Maintains strict intra-cluster semantic/incident coherence across all merged articles", () => {
    const { stories } = loadLiveOutFeed();
    const incoherent = [];

    for (const s of stories) {
      const arts = s.articles || [];
      for (let i = 0; i < arts.length; i++) {
        for (let j = i + 1; j < arts.length; j++) {
          if (!canArticlesPotentiallyMerge(arts[i], arts[j])) {
            incoherent.push(`${s.id}: "${arts[i].headline}" + "${arts[j].headline}"`);
          }
        }
      }
    }

    assert.deepEqual(incoherent, [], `Incoherent multi-article clusters:\n${incoherent.join("\n")}`);
  });

  it("7. Enforces event lifecycle consistency (no stale live/preview headlines on finished matches)", () => {
    const { generatedAt, stories } = loadLiveOutFeed();
    const refNow = generatedAt ? new Date(generatedAt).getTime() : Date.now();
    const lifecycleErrors = [];

    const finalClusters = stories.filter(
      (s) => s.eventPhase === "final_result" && (s.entityKeys || []).length >= 2
    );

    for (const s of stories) {
      const headPhase = detectEventPhase({ headline: s.headline, excerpt: "" });
      const sumPhase = detectEventPhase({ headline: s.summary, excerpt: "" });
      const artPhases = (s.articles || []).map((a) => a.eventPhase || detectEventPhase(a));

      if (
        (headPhase === "live" || headPhase === "pre_match") &&
        (sumPhase === "final_result" || artPhases.includes("final_result"))
      ) {
        lifecycleErrors.push(`[STALE HEAD=${headPhase} OVER FINAL] ${s.id}: "${s.headline}"`);
      }

      if (s.eventPhase === "final_result") {
        const staleNested = (s.articles || []).filter(
          (a) => a.eventPhase === "live" || a.eventPhase === "pre_match"
        );
        if (staleNested.length > 0) {
          lifecycleErrors.push(`${s.id} final_result still holds ${staleNested.length} live/pre_match articles`);
        }
      }

      const effectivePhase = s.eventPhase || headPhase;
      if (effectivePhase === "live" && refNow - (s.pubDateTimestamp || 0) > MAX_LIVE_TICKER_AGE_MS) {
        lifecycleErrors.push(`${s.id} stale live ticker >2.5h old: "${s.headline}"`);
      }

      if (s.eventPhase === "pre_match" && (s.entityKeys || []).length >= 2) {
        const stEnts = new Set(s.entityKeys);
        const superseded = finalClusters.some((fin) => {
          if (fin.id === s.id) return false;
          let ov = 0;
          for (const k of fin.entityKeys) if (stEnts.has(k)) ov++;
          return ov >= 2 && (fin.pubDateTimestamp || 0) >= (s.pubDateTimestamp || 0) - 2 * 3600 * 1000;
        });
        if (superseded) {
          lifecycleErrors.push(`${s.id} superseded pre_match still in feed: "${s.headline}"`);
        }
      }
    }

    assert.deepEqual(lifecycleErrors, [], `Lifecycle errors:\n${lifecycleErrors.join("\n")}`);
  });

  it("8. Enforces factual entity and scoreline grounding on every headline, summary, and TL;DR bullet", () => {
    const { stories } = loadLiveOutFeed();
    const ungrounded = [];

    for (const s of stories) {
      for (const [field, text] of [
        ["headline", s.headline],
        ["summary", s.summary],
        ...(s.tldrBullets || []).map((b, idx) => [`tldrBullet[${idx}]`, b]),
      ]) {
        const g = verifyGroundedHebrewOutput(text, s.articles || [], s.entityKeys || []);
        if (!g.grounded) {
          ungrounded.push(`${s.id}.${field} (${g.issues.join(", ")}): "${text}"`);
        }
      }
    }

    assert.deepEqual(ungrounded, [], `Ungrounded outputs:\n${ungrounded.join("\n")}`);
  });

  it("9. Enforces strict Hebrew script purity (zero CJK/Arabic/Cyrillic/glued Latin) and zero English-only copy", () => {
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

  it("10. Enforces editorial clarity, valid hero images, strict Depth Bar (no roundups), and built UI cleanliness", () => {
    const { stories } = loadLiveOutFeed();
    const issues = [];

    for (const s of stories) {
      if (s.articleKind !== undefined && !VALID_ARTICLE_KINDS.has(s.articleKind)) {
        issues.push(`[BAD ARTICLE KIND=${s.articleKind}] ${s.id}: "${s.headline}"`);
      }
      if (
        !s.imageUrl ||
        (!s.imageUrl.startsWith("https://") &&
          !s.imageUrl.startsWith("http://") &&
          !s.imageUrl.startsWith("/"))
      ) {
        issues.push(`[BAD IMAGE] ${s.id}: ${s.imageUrl}`);
      }
      if (String(s.summary || "").trim().length < 25) {
        issues.push(`[SHORT SUMMARY] ${s.id}: "${s.summary}"`);
      }
      if (
        (s.articles || []).length > 1 &&
        isVagueHeadline(s.headline) &&
        s.articles.some((a) => !isVagueHeadline(a.headline))
      ) {
        issues.push(`[VAGUE CLUSTER HEAD] ${s.id}: "${s.headline}"`);
      }
      if (s.storyType === "story") {
        if ((s.wordCount || 0) < 650) {
          issues.push(`[DEEP <650w] ${s.id} (${s.wordCount}w): "${s.headline}"`);
        }
        if (s.articleKind === "roundup_multi_event") {
          issues.push(`[ROUNDUP IN DEEP] ${s.id}: "${s.headline}"`);
        }
        if (["live", "pre_match", "final_result"].includes(s.eventPhase)) {
          issues.push(`[MATCH RECAP/PREVIEW IN DEEP] ${s.id} (${s.eventPhase}): "${s.headline}"`);
        }
      }
    }

    assert.deepEqual(issues, [], `Editorial/Depth/Media issues:\n${issues.join("\n")}`);
    assert.ok(filterStoriesForView(stories, "breaking", "all", []).length > 0);
    assert.ok(filterStoriesForView(stories, "stories", "all", []).length > 0);

    if (fs.existsSync(OUT_HTML_PATH)) {
      const html = fs.readFileSync(OUT_HTML_PATH, "utf8");
      assert.equal(html.includes("Tier 1"), false, "Built UI HTML must never contain Tier 1 pills");
    }
  });

  it("11. Enforces core sports category representation and post-cron wall-clock feed freshness", () => {
    const { generatedAt, stories } = loadLiveOutFeed();
    const categoriesPresent = new Set(stories.map((s) => s.category));
    assert.ok(categoriesPresent.has("uefa-tournaments"), "Feed must contain uefa-tournaments stories");
    assert.ok(categoriesPresent.has("israeli-football"), "Feed must contain israeli-football stories");
    assert.ok(categoriesPresent.has("nba"), "Feed must contain nba stories");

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
