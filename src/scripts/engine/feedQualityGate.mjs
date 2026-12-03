/**
 * @fileoverview Single-Source-of-Truth Feed Quality Gate (`src/scripts/engine/feedQualityGate.mjs`).
 * Shared by BOTH `fetchAndCluster.mjs` (Quarantine-Before-Publish) and `tests/live/feedAudit.test.mjs`
 * (Live Production Content QA Gate) so threshold or validation drift ("Split Brain") between the
 * engine and CI/cron tests is impossible by construction.
 */

import { isOffTopicOrPromo, validateHebrewText } from "./validators.mjs";
import {
  detectEventPhase,
  detectExplicitCompetitionBadge,
  extractNormalizedContentTokens,
  hasBasketballScoreline,
  VALID_ARTICLE_KINDS,
} from "./extractEvent.mjs";
import {
  canArticlesPotentiallyMerge,
  isSameLiveMatch,
  isVagueHeadline,
  MAX_LIVE_TICKER_AGE_MS,
} from "./clusterEngine.mjs";
import { verifyGroundedHebrewOutput } from "./synthesizeHebrew.mjs";

/** Competition badges belonging strictly to European/World football (`uefa-tournaments` / `tottenham`). */
export const WORLD_FOOTBALL_BADGES = new Set([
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

/** Maximum isolated edge-case cards quarantined silently before triggering systemic health alert. */
export const MAX_QUARANTINED_COUNT = 5;

/** Maximum tolerated quarantined share (15%) before systemic health check fails CI/cron. */
export const MAX_QUARANTINED_RATIO = 0.15;

const ROUNDUP_RX = /^(?:עדכוני\s+NBA|סיכום\s+(?:הלילה|משחקי)|NBA buzz)/i;

/**
 * Audit a single candidate story card against all per-story production invariants (#1, #2, #3, #4, #6, #7, #8, #9, #10).
 * WHY: Evaluating every published invariant on a candidate story before persistence ensures a single
 * malformed headline from an upstream feed never reaches Firestore or fails an entire nightly cron.
 *
 * @param {object} story - Serialized story object candidate.
 * @param {{ now?: number }} [options={}] - Reference epoch timestamp for live-ticker TTL checks.
 * @returns {{ valid: boolean, violations: Array<{ invariant: number, code: string, message: string }> }}
 */
export function auditSingleStory(story, { now = Date.now() } = {}) {
  const violations = [];
  if (!story || typeof story !== "object") {
    return {
      valid: false,
      violations: [{ invariant: 10, code: "INVALID_OBJECT", message: "Story is not an object" }],
    };
  }

  const pushViolation = (invariant, code, message) => {
    violations.push({ invariant, code, message });
  };

  // Invariant 1: World/European football must never strand in global-stories
  if (
    story.category === "global-stories" &&
    (WORLD_FOOTBALL_BADGES.has(String(story.competitionBadge || "").trim()) ||
      /ריאל מדריד|ברצלונה|מנצ'סטר יונייטד|מנצ'סטר סיטי|פרמייר ליג|לה ליגה|ליגת האלופות/.test(
        `${story.headline || ""} ${story.summary || ""}`
      ))
  ) {
    pushViolation(1, "FOOTBALL_IN_GLOBAL", `[${story.competitionBadge}] ${story.headline}`);
  }

  // Invariant 2: Badge-vs-text & category consistency
  const txt = `${story.headline || ""} ${story.summary || ""} ${(story.articles || [])
    .map((a) => `${a.headline || ""} ${a.excerpt || ""}`)
    .join(" ")}`;
  const explicitBadge = detectExplicitCompetitionBadge(txt);

  if (
    story.competitionBadge === "ליגת האלופות" &&
    !/(?:ליגת האלופות|champions league|\bucl\b)/i.test(txt)
  ) {
    pushViolation(2, "FALSE_UCL_BADGE", `[FALSE UCL BADGE] ${story.id}: "${story.headline}"`);
  }
  if (
    story.competitionBadge === "הליגה האירופית" &&
    !/(?:ליגה האירופית|הליגה האירופית|europa league)/i.test(txt)
  ) {
    pushViolation(2, "FALSE_EUROPA_BADGE", `[FALSE EUROPA BADGE] ${story.id}: "${story.headline}"`);
  }
  if (
    story.competitionBadge === "פרמייר ליג" &&
    ["ליגת האלופות", "צ'מפיונשיפ", "גביע העולם"].includes(explicitBadge)
  ) {
    pushViolation(
      2,
      "WRONG_PL_BADGE",
      `[WRONG PL BADGE OVER ${explicitBadge}] ${story.id}: "${story.headline}"`
    );
  }
  if (story.category === "nba") {
    const fullNbaEvidence = `${txt} ${story.originSourceName || ""} ${(story.articles || [])
      .map(
        (a) =>
          `${a.sourceName || ""} ${a.originalUrl || ""} ${(a.contentParagraphs || [])
            .slice(0, 3)
            .join(" ")}`
      )
      .join(" ")}`;
    const hasNbaSignal =
      /\bnba\b|\/nba\//i.test(fullNbaEvidence) ||
      (story.entityKeys || []).some((k) => k.startsWith("basketball:"));
    const hasFootballEntity = (story.entityKeys || []).some((k) => k.startsWith("football:"));
    if (
      hasFootballEntity ||
      /ליגת האלופות|champions league|\bucl\b/i.test(txt) ||
      (/כדורגל/i.test(txt) && !hasNbaSignal)
    ) {
      pushViolation(2, "FOOTBALL_IN_NBA", `[FOOTBALL TAGGED AS NBA] ${story.id}: "${story.headline}"`);
    }
  }
  if (story.category === "israeli-basketball" && ["יורוליג", "יורוקאפ"].includes(story.competitionBadge)) {
    pushViolation(
      2,
      "EUROLEAGUE_IN_ISRAELI_BBALL",
      `[EUROLEAGUE UNDER ISRAELI-BBALL] ${story.id}: "${story.headline}"`
    );
  }
  if (
    story.category === "uefa-tournaments" &&
    ["ליגת העל", "ליגה לאומית", "גביע המדינה", "נבחרת ישראל"].includes(story.competitionBadge)
  ) {
    pushViolation(
      2,
      "ISRAELI_FOOTBALL_IN_WORLD",
      `[ISRAELI FOOTBALL UNDER WORLD FOOTBALL] ${story.id}: "${story.headline}" (${story.competitionBadge})`
    );
  }
  if (
    story.category === "israeli-football" &&
    [
      "גביע העולם",
      "פרמייר ליג",
      "לה ליגה",
      "סרייה A",
      "בונדסליגה",
      "צ'מפיונשיפ",
      "הגביע האנגלי",
    ].includes(story.competitionBadge) &&
    !/ישראל|israel/i.test(txt)
  ) {
    pushViolation(
      2,
      "FOREIGN_FOOTBALL_IN_ISRAELI",
      `[FOREIGN FOOTBALL UNDER ISRAELI-FOOTBALL] ${story.id}: "${story.headline}" (${story.competitionBadge})`
    );
  }
  if (story.category === "global-stories" && story.competitionBadge === "NBA") {
    pushViolation(
      2,
      "NBA_IN_GLOBAL",
      `[NBA BADGE UNDER GLOBAL STORIES] ${story.id}: "${story.headline}"`
    );
  }
  if (
    ["israeli-football", "uefa-tournaments", "tottenham"].includes(story.category) &&
    hasBasketballScoreline(story.headline)
  ) {
    pushViolation(
      2,
      "BASKETBALL_SCORELINE_IN_FOOTBALL",
      `[BASKETBALL SCORELINE IN FOOTBALL (${story.category})] ${story.id}: "${story.headline}"`
    );
  }

  // Invariant 3: Zero betting odds promos, quizzes, or cultural fluff
  if (
    isOffTopicOrPromo(story.articles?.[0]?.originalUrl || "", `${story.headline || ""} ${story.summary || ""}`) ||
    (story.articles || []).some((a) =>
      isOffTopicOrPromo(a.originalUrl || "", `${a.headline || ""} ${a.excerpt || ""}`)
    )
  ) {
    pushViolation(3, "PROMO_OR_OFF_TOPIC", `${story.id}: "${story.headline}"`);
  }

  // Invariant 4 (per card): strictly <= 1 article per publisher
  const seenSources = new Set();
  for (const art of story.articles || []) {
    if (seenSources.has(art.sourceId)) {
      pushViolation(
        4,
        "SAME_PUBLISHER_DUP",
        `${story.id} duplicate ${art.sourceName} (${story.headline})`
      );
    }
    seenSources.add(art.sourceId);
  }

  // Invariant 6: intra-cluster coherence
  const arts = story.articles || [];
  for (let i = 0; i < arts.length; i++) {
    for (let j = i + 1; j < arts.length; j++) {
      if (!canArticlesPotentiallyMerge(arts[i], arts[j])) {
        pushViolation(
          6,
          "INCOHERENT_CLUSTER",
          `${story.id}: "${arts[i].headline}" + "${arts[j].headline}"`
        );
      }
    }
  }

  // Invariant 7 (per card): lifecycle & live ticker TTL consistency
  const headPhase = detectEventPhase({ headline: story.headline, excerpt: "" });
  const sumPhase = detectEventPhase({ headline: story.summary, excerpt: "" });
  const artPhases = arts.map((a) => a.eventPhase || detectEventPhase(a));

  if (
    (headPhase === "live" || headPhase === "pre_match") &&
    (sumPhase === "final_result" || artPhases.includes("final_result"))
  ) {
    pushViolation(7, "STALE_HEAD_OVER_FINAL", `[STALE HEAD=${headPhase} OVER FINAL] ${story.id}: "${story.headline}"`);
  }
  if (story.eventPhase === "final_result") {
    const staleNested = arts.filter(
      (a) => a.eventPhase === "live" || a.eventPhase === "pre_match"
    );
    if (staleNested.length > 0) {
      pushViolation(
        7,
        "STALE_NESTED_IN_FINAL",
        `${story.id} final_result still holds ${staleNested.length} live/pre_match articles`
      );
    }
  }
  const effectivePhase = story.eventPhase || headPhase;
  if (effectivePhase === "live" && now - (story.pubDateTimestamp || 0) > MAX_LIVE_TICKER_AGE_MS) {
    pushViolation(7, "STALE_LIVE_TICKER", `${story.id} stale live ticker >2.5h old: "${story.headline}"`);
  }

  // Invariant 8 & 9: Factual grounding + strict Hebrew script purity across headline, summary, TL;DR bullets
  const fieldsToVerify = [
    ["headline", story.headline],
    ["summary", story.summary],
    ...(story.tldrBullets || []).map((b, idx) => [`tldrBullet[${idx}]`, b]),
  ];
  for (const [field, text] of fieldsToVerify) {
    const g = verifyGroundedHebrewOutput(text, arts, story.entityKeys || []);
    if (!g.grounded) {
      pushViolation(8, "UNGROUNDED_OUTPUT", `${story.id}.${field} (${g.issues.join(", ")}): "${text}"`);
    }
    if (!/[\u0590-\u05ff]/.test(String(text || ""))) {
      pushViolation(9, "MISSING_HEBREW", `${story.id}.${field} missing Hebrew characters: "${text}"`);
    }
    const scriptCheck = validateHebrewText(text);
    if (!scriptCheck.valid) {
      pushViolation(
        9,
        "SCRIPT_PURITY",
        `${story.id}.${field} script issue (${scriptCheck.issues.join(", ")}): "${text}"`
      );
    }
  }

  // Invariant 10: Editorial clarity, valid image URL, enum, and Depth Bar rules
  if (story.articleKind !== undefined && !VALID_ARTICLE_KINDS.has(story.articleKind)) {
    pushViolation(10, "BAD_ARTICLE_KIND", `[BAD ARTICLE KIND=${story.articleKind}] ${story.id}: "${story.headline}"`);
  }
  if (
    !story.imageUrl ||
    (!story.imageUrl.startsWith("https://") &&
      !story.imageUrl.startsWith("http://") &&
      !story.imageUrl.startsWith("/"))
  ) {
    pushViolation(10, "BAD_IMAGE", `[BAD IMAGE] ${story.id}: ${story.imageUrl}`);
  }
  if (String(story.summary || "").trim().length < 25) {
    pushViolation(10, "SHORT_SUMMARY", `[SHORT SUMMARY] ${story.id}: "${story.summary}"`);
  }
  if (
    arts.length > 1 &&
    isVagueHeadline(story.headline) &&
    arts.some((a) => !isVagueHeadline(a.headline))
  ) {
    pushViolation(10, "VAGUE_CLUSTER_HEAD", `[VAGUE CLUSTER HEAD] ${story.id}: "${story.headline}"`);
  }
  if (story.storyType === "story") {
    if ((story.wordCount || 0) < 650) {
      pushViolation(10, "DEEP_UNDER_650W", `[DEEP <650w] ${story.id} (${story.wordCount}w): "${story.headline}"`);
    }
    if (story.articleKind === "roundup_multi_event") {
      pushViolation(10, "ROUNDUP_IN_DEEP", `[ROUNDUP IN DEEP] ${story.id}: "${story.headline}"`);
    }
    if (["live", "pre_match", "final_result"].includes(story.eventPhase)) {
      pushViolation(
        10,
        "MATCH_IN_DEEP",
        `[MATCH RECAP/PREVIEW IN DEEP] ${story.id} (${story.eventPhase}): "${story.headline}"`
      );
    }
  }

  return { valid: violations.length === 0, violations };
}

/**
 * Audit feed-wide pairwise and cross-story invariants (#4 duplicate IDs, #5 duplicate/shadowing pairs, #7 superseded previews).
 * @param {object[]} stories
 * @returns {{
 *   duplicateStoryIds: Array<{ index: number, reason: string }>,
 *   duplicatePairs: Array<{ i: number, j: number, reason: string }>,
 *   supersededPreMatches: Array<{ index: number, reason: string }>
 * }}
 */
export function findFeedPairwiseViolations(stories = []) {
  const duplicateStoryIds = [];
  const duplicatePairs = [];
  const supersededPreMatches = [];

  if (!Array.isArray(stories) || stories.length === 0) {
    return { duplicateStoryIds, duplicatePairs, supersededPreMatches };
  }

  const seenStoryIds = new Set();
  for (let i = 0; i < stories.length; i++) {
    const s = stories[i];
    if (seenStoryIds.has(s.id)) {
      duplicateStoryIds.push({ index: i, reason: `${s.id} (${s.headline})` });
    }
    seenStoryIds.add(s.id);
  }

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
          duplicatePairs.push({
            i,
            j,
            reason: `[cross-cat ${a.category}<=>${b.category} dice:${dice.toFixed(2)}, ov:${ov}] "${a.headline}" <==> "${b.headline}"`,
          });
        }
        continue;
      }

      const eitherRoundup =
        a.articleKind === "roundup_multi_event" ||
        b.articleKind === "roundup_multi_event" ||
        ROUNDUP_RX.test(a.headline || "") ||
        ROUNDUP_RX.test(b.headline || "");
      const sameSubEvent = (a.subEventType || "general_news") === (b.subEventType || "general_news");
      if (
        isSameLiveMatch(a, b) ||
        ov >= 4 ||
        ((eitherRoundup || sameSubEvent) && ov >= 3 && dice >= 0.45)
      ) {
        duplicatePairs.push({
          i,
          j,
          reason: `[dice:${dice.toFixed(2)}, ov:${ov}] "${a.headline}" <==> "${b.headline}"`,
        });
      }
    }
  }

  const finalClusters = stories.filter(
    (s) => s.eventPhase === "final_result" && (s.entityKeys || []).length >= 2
  );
  for (let i = 0; i < stories.length; i++) {
    const s = stories[i];
    if (s.eventPhase === "pre_match" && (s.entityKeys || []).length >= 2) {
      const stEnts = new Set(s.entityKeys);
      const superseded = finalClusters.some((fin) => {
        if (fin.id === s.id) return false;
        let ov = 0;
        for (const k of fin.entityKeys) if (stEnts.has(k)) ov++;
        return ov >= 2 && (fin.pubDateTimestamp || 0) >= (s.pubDateTimestamp || 0) - 2 * 3600 * 1000;
      });
      if (superseded) {
        supersededPreMatches.push({
          index: i,
          reason: `${s.id} superseded pre_match still in feed: "${s.headline}"`,
        });
      }
    }
  }

  return { duplicateStoryIds, duplicatePairs, supersededPreMatches };
}

/**
 * Quarantine any invalid, ungrounded, duplicate, or superseded cards BEFORE persisting to Firestore or CDN feeds.
 * WHY: Isolating an anomalous upstream headline keeps 100% of production feeds clean without letting a single
 * weird headline wake up nightly cron alerts while preserving systemic failure detection via `evaluateQuarantineHealth()`.
 *
 * @param {object[]} stories - Gravity-ordered candidate stories ready for persistence.
 * @param {{ now?: number }} [options={}]
 * @returns {{
 *   accepted: object[],
 *   quarantined: Array<{ id: string, headline: string, reasons: string[] }>
 * }}
 */
export function quarantineStoriesBeforePublish(stories = [], { now = Date.now() } = {}) {
  const quarantined = [];
  const candidates = [];

  for (const st of stories || []) {
    const audit = auditSingleStory(st, { now });
    if (!audit.valid) {
      quarantined.push({
        id: String(st?.id || "unknown"),
        headline: String(st?.headline || "").slice(0, 90),
        reasons: audit.violations.map((v) => v.message),
      });
      continue;
    }
    candidates.push(st);
  }

  const droppedIndices = new Set();
  const pairwise = findFeedPairwiseViolations(candidates);

  for (const dupId of pairwise.duplicateStoryIds) {
    if (!droppedIndices.has(dupId.index)) {
      droppedIndices.add(dupId.index);
      quarantined.push({
        id: String(candidates[dupId.index].id),
        headline: String(candidates[dupId.index].headline || "").slice(0, 90),
        reasons: [dupId.reason],
      });
    }
  }

  for (const sup of pairwise.supersededPreMatches) {
    if (!droppedIndices.has(sup.index)) {
      droppedIndices.add(sup.index);
      quarantined.push({
        id: String(candidates[sup.index].id),
        headline: String(candidates[sup.index].headline || "").slice(0, 90),
        reasons: [sup.reason],
      });
    }
  }

  for (const pair of pairwise.duplicatePairs) {
    if (droppedIndices.has(pair.i) || droppedIndices.has(pair.j)) continue;
    const stA = candidates[pair.i];
    const stB = candidates[pair.j];
    const scoreA = (stA.independentSourceCount || 1) * 10000 + (stA.gravityScore || 0);
    const scoreB = (stB.independentSourceCount || 1) * 10000 + (stB.gravityScore || 0);
    const dropIdx = scoreB > scoreA ? pair.i : pair.j;
    droppedIndices.add(dropIdx);
    quarantined.push({
      id: String(candidates[dropIdx].id),
      headline: String(candidates[dropIdx].headline || "").slice(0, 90),
      reasons: [`[POST-GATE DUP] ${pair.reason}`],
    });
  }

  const accepted = candidates.filter((_, idx) => !droppedIndices.has(idx));
  return { accepted, quarantined };
}

/**
 * Determine whether quarantine counts are within normal edge-case bounds vs indicating a systemic regression.
 * @param {{ acceptedCount: number, quarantinedCount: number }} metrics
 * @returns {{ healthy: boolean, ratio: number, reason: string | null }}
 */
export function evaluateQuarantineHealth({ acceptedCount = 0, quarantinedCount = 0 } = {}) {
  const total = Math.max(0, Number(acceptedCount || 0) + Number(quarantinedCount || 0));
  const count = Math.max(0, Number(quarantinedCount || 0));
  const ratio = total > 0 ? count / total : 0;

  if (count > MAX_QUARANTINED_COUNT) {
    return {
      healthy: false,
      ratio,
      reason: `Systemic quality drop: quarantined ${count} stories (> max ${MAX_QUARANTINED_COUNT})`,
    };
  }
  if (ratio > MAX_QUARANTINED_RATIO) {
    return {
      healthy: false,
      ratio,
      reason: `Systemic quality drop: quarantined ${(ratio * 100).toFixed(1)}% of stories (> ${(MAX_QUARANTINED_RATIO * 100).toFixed(0)}%)`,
    };
  }
  return { healthy: true, ratio, reason: null };
}
