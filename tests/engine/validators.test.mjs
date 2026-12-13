/**
 * @fileoverview Unit & Contract Tests for SportPulse Engine Validators, Timestamps,
 * Ranking Gravity / Diversity Cap, Cluster Caps, Synthesis Cost Control, and Story Schema.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  BREAKING_NEWS_TTL_MS,
  validateHebrewText,
  sanitizeHebrewText,
  extractTruePublishedTimestamp,
  resolveArticleTimestamp,
  validateStoryContract,
} from "../../src/scripts/engine/validators.mjs";
import {
  computeStoryGravity,
  applyDiversityCap,
  selectBalancedCuratedPool,
} from "../../src/scripts/engine/rankingEngine.mjs";
import {
  applyClusterCapsAndOrigin,
  shouldRefreshSynthesis,
} from "../../src/scripts/engine/clusterEngine.mjs";
import {
  buildStoryObject,
  commitBatchOps,
  deduplicateFinalStories,
  determineStoryType,
  isRetryableFirestoreError,
  planFirestoreSyncDeletes,
  planStoryUpserts,
  suppressRoundupDuplicateStories,
  trimStoryForPersistence,
} from "../../src/scripts/fetchAndCluster.mjs";
import {
  auditSingleStory,
  quarantineStoriesBeforePublish,
  evaluateQuarantineHealth,
} from "../../src/scripts/engine/feedQualityGate.mjs";

describe("Hebrew Script Purity Validator", () => {
  it("rejects stray CJK/fullwidth artifacts such as כオスונוס", () => {
    const res = validateHebrewText("שער ניצחון של כオスונוס בדקה ה-90");
    assert.equal(res.valid, false);
    assert.ok(res.issues.some((msg) => msg.includes("CJK")));
  });

  it("rejects mid-word Latin characters glued inside a Hebrew word such as ססאר אספיליקueta", () => {
    const res = validateHebrewText("המגן ססאר אספיליקueta חתם לשנתיים");
    assert.equal(res.valid, false);
    assert.ok(res.issues.some((msg) => msg.includes("mixed Latin/Hebrew")));
  });

  it("rejects stray Arabic and Cyrillic glyphs inside Hebrew text such as טوني פוליס", () => {
    const arabicRes = validateHebrewText("לקראת משחק ארסנל, טوني פוליס מנתח");
    assert.equal(arabicRes.valid, false);
    assert.ok(arabicRes.issues.some((msg) => msg.includes("Arabic")));

    const cyrillicRes = validateHebrewText("שחקן חיפה Дמיטרי כבש שער");
    assert.equal(cyrillicRes.valid, false);
    assert.ok(cyrillicRes.issues.some((msg) => msg.includes("Cyrillic")));

    const thaiRes = validateHebrewText("קנדה ומקסיקו הבטיחו את מקומן בגביע המว הנשים");
    assert.equal(thaiRes.valid, false);
    assert.ok(thaiRes.issues.some((msg) => msg.includes("non-Hebrew/non-Latin")));

    // Ensure sanitizeHebrewText removes only foreign letters without eating adjacent Hebrew letters
    assert.equal(sanitizeHebrewText("שחקן Дמיטרי"), "שחקן מיטרי");
    assert.equal(sanitizeHebrewText("גביע המว הנשים"), "גביע המ הנשים");
  });

  it("accepts clean Hebrew mixed with standalone English acronyms and hyphenated prefixes", () => {
    const res = validateHebrewText("דני אבדיה מככב ב-NBA · Tier 1 · WSL");
    assert.equal(res.valid, true);
    assert.deepEqual(res.issues, []);
  });
});

describe("True Publication Timestamp Extraction & firstSeenAt Locking", () => {
  it("extracts ISO publication timestamp from JSON-LD datePublished", () => {
    const iso = "2026-11-25T18:30:00Z";
    const html = `
      <html><head>
        <script type="application/ld+json">
          {"@context":"https://schema.org","@type":"NewsArticle","datePublished":"${iso}"}
        </script>
      </head><body></body></html>
    `;
    assert.equal(extractTruePublishedTimestamp(html), new Date(iso).getTime());
  });

  it("extracts ISO publication timestamp from OpenGraph article:published_time meta tag", () => {
    const iso = "2026-11-25T14:15:00+02:00";
    const html = `
      <html><head>
        <meta property="article:published_time" content="${iso}" />
      </head><body></body></html>
    `;
    assert.equal(extractTruePublishedTimestamp(html), new Date(iso).getTime());
  });

  it("freezes firstSeenAt when neither HTML nor RSS provides a newer date, and caps future timestamps", () => {
    const now = Date.UTC(2026, 10, 26, 12, 0, 0);
    const frozenFirstSeen = now - 20 * 3600 * 1000;

    const resolvedFrozen = resolveArticleTimestamp({
      rssTs: null,
      htmlTs: null,
      firstSeenAt: frozenFirstSeen,
      now,
    });
    assert.equal(resolvedFrozen, frozenFirstSeen);

    const futureHtml = now + 5 * 3600 * 1000;
    const resolvedCapped = resolveArticleTimestamp({
      rssTs: null,
      htmlTs: futureHtml,
      firstSeenAt: frozenFirstSeen,
      now,
    });
    assert.equal(resolvedCapped, now);
  });
});

describe("Universal Story Gravity & Anti-Monoculture Diversity Cap", () => {
  it("ranks higher independent consensus above single-source stories without league hardcoding", () => {
    const now = Date.UTC(2026, 10, 26, 12, 0, 0);
    const consensusIsraeliBball = {
      id: "cluster-consensus",
      category: "israeli-basketball",
      storyType: "breaking",
      pubDateTimestamp: now - 3600 * 1000,
      independentSourceCount: 4,
      articles: [
        { sourceId: "one", sourceLang: "he", sourceTier: "tier1" },
        { sourceId: "sport5", sourceLang: "he", sourceTier: "tier1" },
        { sourceId: "walla", sourceLang: "he", sourceTier: "tier1" },
        { sourceId: "ynet", sourceLang: "he", sourceTier: "tier1" },
      ],
    };
    const singleUefa = {
      id: "cluster-single-uefa",
      category: "uefa-tournaments",
      storyType: "breaking",
      pubDateTimestamp: now - 3600 * 1000,
      independentSourceCount: 1,
      articles: [{ sourceId: "espn", sourceLang: "en", sourceTier: "tier1" }],
    };

    assert.ok(
      computeStoryGravity(consensusIsraeliBball, now) > computeStoryGravity(singleUefa, now)
    );

    const freshSingleBreaking = {
      id: "cluster-fresh-15m",
      category: "nba",
      storyType: "breaking",
      pubDateTimestamp: now - 15 * 60 * 1000,
      independentSourceCount: 1,
      articles: [{ sourceId: "sport5", sourceLang: "he", sourceTier: "tier1" }],
    };
    const staleDualBreaking = {
      id: "cluster-stale-10h",
      category: "israeli-football",
      storyType: "breaking",
      pubDateTimestamp: now - 10 * 3600 * 1000,
      independentSourceCount: 2,
      articles: [
        { sourceId: "one", sourceLang: "he", sourceTier: "tier1" },
        { sourceId: "walla", sourceLang: "he", sourceTier: "tier1" },
      ],
    };
    assert.ok(
      computeStoryGravity(freshSingleBreaking, now) > computeStoryGravity(staleDualBreaking, now),
      "Fresh 15m breaking news should outrank a 10h-old 2-source story"
    );
  });

  it("caps top-10 feed slots at a maximum of 3 items per category when diverse stories exist", () => {
    const now = Date.UTC(2026, 10, 26, 12, 0, 0);
    const stories = [];

    // 6 high-scoring NBA stories
    for (let i = 0; i < 6; i++) {
      stories.push({
        id: `nba-${i}`,
        category: "nba",
        storyType: "story",
        pubDateTimestamp: now - i * 60000,
        independentSourceCount: 5,
        articles: [
          { sourceId: "espn", sourceLang: "en", sourceTier: "tier1" },
          { sourceId: "one", sourceLang: "he", sourceTier: "tier1" },
        ],
      });
    }

    // 8 diverse non-NBA stories across 4 categories
    const otherCats = ["tottenham", "israeli-football", "uefa-tournaments", "euroleague"];
    for (let i = 0; i < 8; i++) {
      const cat = otherCats[i % otherCats.length];
      stories.push({
        id: `other-${i}`,
        category: cat,
        storyType: "breaking",
        pubDateTimestamp: now - i * 60000,
        independentSourceCount: 2,
        articles: [
          { sourceId: "bbc", sourceLang: "en", sourceTier: "tier1" },
          { sourceId: "sport5", sourceLang: "he", sourceTier: "tier1" },
        ],
      });
    }

    const ranked = applyDiversityCap(stories, { topN: 10, maxPerCategory: 3, now });
    const top10 = ranked.slice(0, 10);
    const countsByCategory = new Map();
    for (const s of top10) {
      countsByCategory.set(s.category, (countsByCategory.get(s.category) || 0) + 1);
    }

    assert.equal(top10.length, 10);
    for (const [cat, count] of countsByCategory.entries()) {
      assert.ok(count <= 3, `Category ${cat} exceeded cap in top 10 with ${count} items`);
    }
  });
});

describe("Cluster Caps, Origin Tracking & Synthesis Milestone Cost Control", () => {
  it("caps clusters at 8 articles total, strictly 1 per publisher, and records earliest originSourceName", () => {
    const baseTs = Date.UTC(2026, 10, 26, 8, 0, 0);
    const clusterArticles = [
      { sourceId: "bbc", sourceName: "BBC Sport", sourceLang: "en", headline: "BBC 1", originalUrl: "https://bbc.co.uk/1", pubDateTimestamp: baseTs + 30000, wordCount: 400 },
      { sourceId: "bbc", sourceName: "BBC Sport", sourceLang: "en", headline: "BBC 2", originalUrl: "https://bbc.co.uk/2", pubDateTimestamp: baseTs + 40000, wordCount: 380 },
      { sourceId: "ynet", sourceName: "Ynet ספורט", sourceLang: "he", headline: "Ynet 1", originalUrl: "https://ynet.co.il/1", pubDateTimestamp: baseTs + 50000, wordCount: 360 },
      { sourceId: "ynet", sourceName: "Ynet ספורט", sourceLang: "he", headline: "Ynet 2", originalUrl: "https://ynet.co.il/2", pubDateTimestamp: baseTs + 45000, wordCount: 320 },
      { sourceId: "guardian", sourceName: "The Guardian", sourceLang: "en", headline: "Guardian 1", originalUrl: "https://guardian.com/1", pubDateTimestamp: baseTs + 20000, wordCount: 500 },
      { sourceId: "skysports", sourceName: "Sky Sports", sourceLang: "en", headline: "Sky 1", originalUrl: "https://skysports.com/1", pubDateTimestamp: baseTs + 60000, wordCount: 350 },
      { sourceId: "footballlondon", sourceName: "Football.London", sourceLang: "en", headline: "FL 1", originalUrl: "https://fl.co.uk/1", pubDateTimestamp: baseTs + 70000, wordCount: 340 },
      { sourceId: "cartilage", sourceName: "Cartilage Free Captain", sourceLang: "en", headline: "CFC 1", originalUrl: "https://cfc.com/1", pubDateTimestamp: baseTs + 80000, wordCount: 330 },
      { sourceId: "espn", sourceName: "ESPN FC", sourceLang: "en", headline: "ESPN 1", originalUrl: "https://espn.com/1", pubDateTimestamp: baseTs + 90000, wordCount: 320 },
      { sourceId: "one", sourceName: "ONE", sourceLang: "he", headline: "ONE 1", originalUrl: "https://one.co.il/1", pubDateTimestamp: baseTs, wordCount: 300 },
      { sourceId: "sport5", sourceName: "ספורט 5", sourceLang: "he", headline: "Sport5 1", originalUrl: "https://sport5.co.il/1", pubDateTimestamp: baseTs + 10000, wordCount: 290 },
      { sourceId: "walla", sourceName: "וואלה! ספורט", sourceLang: "he", headline: "Walla 1", originalUrl: "https://walla.co.il/1", pubDateTimestamp: baseTs + 15000, wordCount: 280 },
    ];

    const result = applyClusterCapsAndOrigin(clusterArticles);
    assert.equal(result.originSourceName, "ONE");
    assert.equal(result.articles.length, 8);

    const bbcCount = result.articles.filter((a) => a.sourceId === "bbc").length;
    const ynetCount = result.articles.filter((a) => a.sourceId === "ynet").length;
    assert.ok(bbcCount <= 1, `Expected max 1 article per publisher (BBC), got ${bbcCount}`);
    assert.equal(ynetCount, 1, `Expected strictly 1 Ynet article in cluster, got ${ynetCount}`);
    assert.equal(result.independentSourceCount, new Set(result.articles.map((a) => a.sourceId)).size);
  });

  it("triggers shouldRefreshSynthesis at 1 -> 2 -> 4 -> 8 milestones and skips 2 -> 3", () => {
    assert.equal(shouldRefreshSynthesis(0, 1), true);
    assert.equal(shouldRefreshSynthesis(1, 2), true);
    assert.equal(shouldRefreshSynthesis(2, 3), false);
    assert.equal(shouldRefreshSynthesis(2, 4), true);
    assert.equal(shouldRefreshSynthesis(3, 4), true);
    assert.equal(shouldRefreshSynthesis(4, 5), false);
    assert.equal(shouldRefreshSynthesis(4, 8), true);
    assert.equal(shouldRefreshSynthesis(7, 8), true);
    assert.equal(shouldRefreshSynthesis(2, 3, true), true);
  });
});

describe("Story Schema Contract & buildStoryObject", () => {
  it("validates a complete Story produced by buildStoryObject() and rejects malformed stories", () => {
    const now = Date.UTC(2026, 10, 26, 12, 0, 0);
    const rawGroup = [
      {
        id: "art-one-1",
        sourceId: "one",
        sourceName: "ONE",
        sourceLang: "he",
        headline: "מכבי חיפה נערכת למחזור הליגה הקרוב",
        excerpt: "הירוקים קיימו אימון מסכם לקראת המשחק.",
        publishedAt: "11:30",
        pubDateTimestamp: now - 30 * 60 * 1000,
        originalUrl: "https://one.co.il/article/haifa-prep",
        contentParagraphs: new Array(7).fill("פסקה מלאה מתוך הכתבה על ההכנות של הקבוצה למחזור הקרוב."),
        wordCount: 850,
        category: "israeli-football",
        competitionBadge: "ליגת העל",
        articleKind: "single_event",
        eventPhase: "general",
        entityKeys: ["football:men:maccabi_haifa"],
        storyType: determineStoryType(
          "מכבי חיפה נערכת למחזור הליגה הקרוב",
          new Array(7).fill("פסקה מלאה מתוך הכתבה על ההכנות של הקבוצה למחזור הקרוב."),
          850,
          "he",
          "general"
        ),
      },
    ];

    const story = buildStoryObject(rawGroup);
    assert.equal(story.storyType, "story");
    assert.equal(validateStoryContract(story).valid, true);

    // A4 raised Depth Bar checks: routine 600-733w match recaps/previews stay "breaking";
    // true >=800w features or >=650w explicit editorials earn "story".
    const sixParagraphs = new Array(6).fill("פסקה מלאה.");
    const sevenParagraphs = new Array(7).fill("פסקה מלאה.");
    assert.equal(
      determineStoryType("מכבי חיפה ניצחה 1:3 את בני סכנין", sevenParagraphs, 720, "he", "final_result"),
      "breaking"
    );
    assert.equal(
      determineStoryType("לקראת הדרבי הירושלמי: בית\"ר מוכנה", sevenParagraphs, 733, "he", "pre_match"),
      "breaking"
    );
    assert.equal(
      determineStoryType("ראיון עומק עם הכוכב הישראלי באירופה", sixParagraphs, 680, "he", "general"),
      "story"
    );
    assert.equal(
      determineStoryType("מסע הקאמבק של המועדון הגדול באירופה", sevenParagraphs, 860, "en", "general"),
      "story"
    );
    assert.equal(
      determineStoryType(
        "עדכוני NBA: וושינגטון פיטרה את המאמן בריאן קיף",
        sevenParagraphs,
        1300,
        "en",
        "general",
        "roundup_multi_event"
      ),
      "breaking"
    );

    const dedupedRoundups = suppressRoundupDuplicateStories([
      {
        id: "cluster-single-wiz",
        category: "nba",
        articleKind: "single_event",
        headline: "וושינגטון וויזארדס פיטרו את מאמן הקבוצה בריאן קיף",
      },
      {
        id: "cluster-roundup-wiz",
        category: "nba",
        articleKind: "roundup_multi_event",
        headline: "עדכוני NBA: וושינגטון וויזארדס פיטרו את המאמן בריאן קיף",
      },
    ]);
    assert.deepEqual(dedupedRoundups.map((s) => s.id), ["cluster-single-wiz"]);

    const dedupedSameRoundups = suppressRoundupDuplicateStories([
      {
        id: "cluster-roundup-ashdod-1",
        category: "israeli-football",
        articleKind: "roundup_multi_event",
        independentSourceCount: 1,
        wordCount: 320,
        pubDateTimestamp: Date.UTC(2026, 10, 30, 20, 0),
        headline: "אשדוד חזרה לפסגה, בני יהודה מעדה מול עפולה",
      },
      {
        id: "cluster-roundup-ashdod-2",
        category: "israeli-football",
        articleKind: "roundup_multi_event",
        independentSourceCount: 1,
        wordCount: 540,
        pubDateTimestamp: Date.UTC(2026, 10, 30, 21, 0),
        headline: "מ.ס. אשדוד חזרה לפסגה, בני יהודה חילצה 3:3 בעפולה",
      },
    ]);
    assert.deepEqual(dedupedSameRoundups.map((s) => s.id), ["cluster-roundup-ashdod-2"]);

    const nowTs = Date.UTC(2026, 10, 30, 22, 0);
    const dedupedSingles = deduplicateFinalStories([
      {
        id: "cluster-latvia-1",
        category: "israeli-basketball",
        competitionBadge: "ספורט עולמי",
        articleKind: "single_event",
        subEventType: "match_coverage",
        eventPhase: "final_result",
        independentSourceCount: 1,
        wordCount: 280,
        pubDateTimestamp: nowTs - 15 * 60 * 1000,
        headline: "ממשיכה לאכזב: ישראל הפסידה 84:73 ללטביה",
        articles: [
          {
            id: "a-ynet",
            sourceId: "ynet",
            sourceName: "Ynet ספורט",
            sourceLang: "he",
            headline: "ממשיכה לאכזב: ישראל הפסידה 84:73 ללטביה",
            originalUrl: "https://ynet.co.il/sport/latvia-1",
            publishedAt: "21:45",
            pubDateTimestamp: nowTs - 15 * 60 * 1000,
            contentParagraphs: ["ישראל הפסידה 84:73 ללטביה במוקדמות."],
            wordCount: 280,
          },
        ],
      },
      {
        id: "cluster-latvia-2",
        category: "israeli-basketball",
        competitionBadge: "נבחרת ישראל",
        articleKind: "single_event",
        subEventType: "match_coverage",
        eventPhase: "final_result",
        independentSourceCount: 1,
        wordCount: 310,
        pubDateTimestamp: nowTs - 5 * 60 * 1000,
        headline: "ממשיכה לאכזב: ישראל הפסידה 84:73 ללטביה",
        articles: [
          {
            id: "a-one",
            sourceId: "one",
            sourceName: "ONE",
            sourceLang: "he",
            headline: "ממשיכה לאכזב: ישראל הפסידה 84:73 ללטביה",
            originalUrl: "https://one.co.il/latvia-2",
            publishedAt: "21:55",
            pubDateTimestamp: nowTs - 5 * 60 * 1000,
            contentParagraphs: ["נבחרת ישראל נכנעה 84:73 ללטביה."],
            wordCount: 310,
          },
        ],
      },
    ]);
    assert.equal(dedupedSingles.length, 1);
    assert.equal(dedupedSingles[0].articles.length, 2);
    assert.equal(dedupedSingles[0].independentSourceCount, 2);

    const crossCatDup = deduplicateFinalStories([
      {
        id: "cluster-cross-1",
        category: "israeli-basketball",
        articleKind: "single_event",
        subEventType: "match_coverage",
        independentSourceCount: 2,
        wordCount: 300,
        pubDateTimestamp: nowTs,
        headline: "מאמן הנבחרת הודה אחרי ההפסד הכואב: לא עמדנו בקצב",
        articles: [{ id: "a1", sourceId: "ynet" }, { id: "a2", sourceId: "one" }],
      },
      {
        id: "cluster-cross-2",
        category: "global-stories",
        articleKind: "single_event",
        subEventType: "match_coverage",
        independentSourceCount: 1,
        wordCount: 250,
        pubDateTimestamp: nowTs - 60000,
        headline: "מאמן הנבחרת הודה אחרי ההפסד הכואב מול לטביה",
        articles: [{ id: "a3", sourceId: "walla" }],
      },
    ]);
    assert.deepEqual(crossCatDup.map((s) => s.id), ["cluster-cross-1"]);

    const mixedSubDup = deduplicateFinalStories([
      {
        id: "cluster-avdija-match",
        category: "nba",
        articleKind: "single_event",
        subEventType: "match_coverage",
        independentSourceCount: 2,
        wordCount: 320,
        pubDateTimestamp: nowTs,
        headline: '"עושה הרבה הצגות": מאמן מינסוטה עקץ את אבדיה, בפורטלנד החמיאו',
        articles: [{ id: "a-ynet", sourceId: "ynet" }, { id: "a-walla", sourceId: "walla" }],
      },
      {
        id: "cluster-avdija-quote-dup",
        category: "nba",
        articleKind: "single_event",
        subEventType: "off_pitch_drama",
        independentSourceCount: 1,
        wordCount: 220,
        pubDateTimestamp: nowTs - 60000,
        headline: 'מאמן מינסוטה תקף את דני אבדיה: "עושה הרבה פלופים"',
        articles: [{ id: "a-walla-2", sourceId: "walla" }],
      },
    ]);
    assert.deepEqual(mixedSubDup.map((s) => s.id), ["cluster-avdija-match"]);

    const postSynthDup = deduplicateFinalStories(
      [
        {
          id: "cluster-spurs-presser",
          category: "tottenham",
          articleKind: "single_event",
          subEventType: "match_coverage",
          independentSourceCount: 1,
          wordCount: 400,
          pubDateTimestamp: nowTs,
          headline: "מסיבת עיתונאים בטוטנהאם: רוברטו דה זרבי לקראת המשחק מול פולהאם",
          summary: "מאמן טוטנהאם דיבר על מצב הפצועים לפני המשחק מול פולהאם.",
          tldrBullets: ["נקודה מאומתת 1", "נקודה מאומתת 2"],
          articles: [
            {
              id: "a-fl-1",
              sourceId: "footballlondon",
              sourceName: "Football.London",
              title: "Tottenham press conference LIVE - De Zerbi on Fulham",
            },
          ],
        },
        {
          id: "cluster-spurs-update",
          category: "tottenham",
          articleKind: "single_event",
          subEventType: "injury_report",
          independentSourceCount: 1,
          wordCount: 300,
          pubDateTimestamp: nowTs - 60000,
          headline: "חדשות טוטנהאם: רוברטו דה זרבי סיפק עדכון על שחקנים לקראת פולהאם",
          summary: "עדכון שחקנים לפני פולהאם.",
          tldrBullets: ["עדכון פצועים"],
          articles: [
            {
              id: "a-fl-2",
              sourceId: "footballlondon",
              sourceName: "Football.London",
              title: "Tottenham boost confirmed ahead of Fulham",
            },
          ],
        },
      ],
      { preserveSynthesized: true }
    );
    assert.deepEqual(postSynthDup.map((s) => s.id), ["cluster-spurs-presser"]);
    assert.equal(
      postSynthDup[0].headline,
      "מסיבת עיתונאים בטוטנהאם: רוברטו דה זרבי לקראת המשחק מול פולהאם"
    );
    assert.deepEqual(postSynthDup[0].tldrBullets, ["נקודה מאומתת 1", "נקודה מאומתת 2"]);

    // Regression (run 46952636827): overlap === 3 && dice ~0.46 same-category duplicate cards
    const dice46Dup = deduplicateFinalStories(
      [
        {
          id: "cluster-manutd-rel-1",
          category: "uefa-tournaments",
          articleKind: "single_event",
          subEventType: "general_news",
          independentSourceCount: 1,
          wordCount: 310,
          pubDateTimestamp: nowTs,
          headline: 'מנצ\'סטר יונייטד בסכנת ירידה ממשיות בפרמייר ליג',
          articles: [{ id: "a-bbc-rel", sourceId: "bbc" }],
        },
        {
          id: "cluster-manutd-rel-2",
          category: "uefa-tournaments",
          articleKind: "feature_opinion",
          subEventType: "general_news",
          independentSourceCount: 1,
          wordCount: 280,
          pubDateTimestamp: nowTs - 60000,
          headline: '"מי לעזאזל היא מנצ\'סטר יונייטד": מועדון הפאר בדרך לירידה?',
          articles: [{ id: "a-walla-rel", sourceId: "walla" }],
        },
      ],
      { preserveSynthesized: true }
    );
    assert.equal(dice46Dup.length, 1);
    assert.equal(dice46Dup[0].independentSourceCount, 2);
    assert.equal(dice46Dup[0].headline, "מנצ'סטר יונייטד בסכנת ירידה ממשיות בפרמייר ליג");

    // Regression: post-synthesis roundup colliding with single_event at ov >= 3 && dice >= 0.45
    const suppressedRoundup = suppressRoundupDuplicateStories([
      {
        id: "cluster-single-united",
        category: "uefa-tournaments",
        articleKind: "single_event",
        headline: "מנצ'סטר יונייטד בסכנת ירידה ממשית בפרמייר ליג",
      },
      {
        id: "cluster-roundup-united",
        category: "uefa-tournaments",
        articleKind: "roundup_multi_event",
        headline: "סיכום הפרמייר ליג: מנצ'סטר יונייטד בסכנת ירידה",
      },
    ]);
    assert.deepEqual(suppressedRoundup.map((s) => s.id), ["cluster-single-united"]);

    const missingFields = { ...story, headline: "", articles: [], pubDateTimestamp: undefined };
    const missingCheck = validateStoryContract(missingFields);
    assert.equal(missingCheck.valid, false);
    assert.ok(missingCheck.errors.length >= 3);

    const corruptedHebrew = { ...story, headline: "שער של כオスונוס", summary: "ססאר אספיליקueta חתם" };
    const scriptCheck = validateStoryContract(corruptedHebrew);
    assert.equal(scriptCheck.valid, false);
    assert.equal(scriptCheck.errors.length, 2);

    const englishLeakCheck = validateStoryContract({
      ...story,
      headline: "Mario Hezonja embraces dirty work for Cavs",
    });
    assert.equal(englishLeakCheck.valid, false);
    assert.ok(englishLeakCheck.errors.some((e) => e.includes("missing required Hebrew")));
  });

  it("plans atomic deletions of zombie same-version duplicates via planFirestoreSyncDeletes", () => {
    const now = Date.UTC(2026, 10, 26, 12, 0, 0);
    const makeFreshStory = (id, url) => ({
      id,
      schemaVersion: 9,
      storyType: "breaking",
      pubDateTimestamp: now - 10 * 60 * 1000,
      articles: [{ originalUrl: url }],
    });

    const freshStories = Array.from({ length: 12 }, (_, idx) =>
      makeFreshStory(`cluster-fresh-${idx}`, `https://example.com/fresh-${idx}`)
    );
    const existingDocs = [
      {
        id: "cluster-fresh-0",
        ref: "ref-keep-0",
        data: freshStories[0],
      },
      {
        // Same schemaVersion (9), still fresh, but superseded cluster ID (e.g. Barcelona NBA -> UCL fix)
        id: "cluster-zombie-nba-barca",
        ref: "ref-zombie-delete",
        data: {
          schemaVersion: 9,
          storyType: "breaking",
          category: "nba",
          pubDateTimestamp: now - 5 * 60 * 1000,
          articles: [{ originalUrl: "https://example.com/fresh-0" }],
        },
      },
      {
        // Stale unrelated doc no longer in curated feed
        id: "cluster-dropped-old",
        ref: "ref-dropped-delete",
        data: {
          schemaVersion: 9,
          storyType: "story",
          pubDateTimestamp: now - 10 * 3600 * 1000,
          articles: [{ originalUrl: "https://example.com/old-1" }],
        },
      },
    ];

    const atomicDeletes = planFirestoreSyncDeletes(existingDocs, freshStories, {
      schemaVersion: 9,
      now,
      minFreshGuard: 10,
    });
    assert.deepEqual(atomicDeletes, ["ref-zombie-delete", "ref-dropped-delete"]);

    // During an outage (< minFreshGuard), preserve unrelated valid docs while still purging URL-superseded ones
    const partialFresh = freshStories.slice(0, 3);
    const outageDeletes = planFirestoreSyncDeletes(existingDocs, partialFresh, {
      schemaVersion: 9,
      now,
      minFreshGuard: 10,
    });
    assert.deepEqual(outageDeletes, ["ref-zombie-delete"]);
  });

  it("quarantines anomalous/duplicate cards before publish and enforces systemic quarantine thresholds", () => {
    const now = Date.UTC(2026, 11, 3, 10, 0, 0);
    const cleanStory = {
      id: "cluster-clean-1",
      headline: "דני אבדיה הצטיין עם 24 נקודות בניצחון פורטלנד",
      summary: "פורטלנד ניצחה בבית לאחר ערב התקפי מצוין של הכוכב הישראלי.",
      category: "nba",
      competitionBadge: "NBA",
      storyType: "breaking",
      articleKind: "single_event",
      subEventType: "match_coverage",
      eventPhase: "final_result",
      imageUrl: "https://example.com/avdija.jpg",
      pubDateTimestamp: now - 15 * 60 * 1000,
      independentSourceCount: 2,
      gravityScore: 420,
      entityKeys: ["basketball:men:portland_trail_blazers"],
      tldrBullets: ["דני אבדיה קלע 24 נקודות במדי פורטלנד."],
      articles: [
        {
          sourceId: "ynet",
          sourceName: "Ynet ספורט",
          headline: "24 נקודות לאבדיה בניצחון פורטלנד",
          excerpt: "פורטלנד ניצחה.",
          originalUrl: "https://ynet.co.il/avdija-1",
        },
        {
          sourceId: "walla",
          sourceName: "וואלה! ספורט",
          headline: "פורטלנד חגגה בזכות 24 נקודות של אבדיה",
          excerpt: "משחק נהדר לפורוורד הישראלי.",
          originalUrl: "https://sports.walla.co.il/avdija-1",
        },
      ],
    };

    assert.equal(auditSingleStory(cleanStory, { now }).valid, true);

    const badUngrounded = {
      ...cleanStory,
      id: "cluster-bad-score",
      headline: "צ'לסי ניצחה 4:0 במשחק דרמטי",
      summary: "ניצחון חשוב לצ'לסי עם 4:0 משכנע במחזור הליגה האנגלית.",
      category: "uefa-tournaments",
      competitionBadge: "פרמייר ליג",
      tldrBullets: [],
      articles: [
        {
          sourceId: "bbc",
          sourceName: "BBC Sport",
          headline: "Chelsea beat Fulham late on",
          excerpt: "Late victory at Stamford Bridge.",
          originalUrl: "https://bbc.co.uk/chelsea-1",
        },
      ],
    };
    const badDup = {
      ...cleanStory,
      id: "cluster-dup-lower",
      headline: "אבדיה כיכב עם 24 נקודות בניצחון של פורטלנד",
      independentSourceCount: 1,
      gravityScore: 100,
      articles: cleanStory.articles.slice(0, 1),
    };

    const { accepted, quarantined } = quarantineStoriesBeforePublish(
      [cleanStory, badUngrounded, badDup],
      { now }
    );
    assert.deepEqual(accepted.map((s) => s.id), ["cluster-clean-1"]);
    assert.deepEqual(
      quarantined.map((q) => q.id).sort(),
      ["cluster-bad-score", "cluster-dup-lower"]
    );

    assert.equal(evaluateQuarantineHealth({ acceptedCount: 55, quarantinedCount: 5 }).healthy, true);
    assert.equal(evaluateQuarantineHealth({ acceptedCount: 55, quarantinedCount: 6 }).healthy, false);
    assert.equal(evaluateQuarantineHealth({ acceptedCount: 10, quarantinedCount: 3 }).healthy, false);
  });

  it("plans diff-only story upserts, caps persisted paragraphs at 6, and preserves existing createdAt", () => {
    const now = Date.UTC(2026, 11, 7, 7, 0, 0);
    const makeParas = (count) => Array.from({ length: count }, (_, idx) => `פסקה ${idx + 1}`);

    const storyBase = {
      id: "cluster-diff-1",
      headline: "ניצחון חשוב למכבי חיפה",
      summary: "מכבי חיפה ניצחה 0:2 בחוץ ועלתה למקום השני.",
      tldrBullets: ["שערים במחצית השנייה.", "שמירה על רשת נקייה."],
      eventPhase: "final_result",
      subEventType: "match_coverage",
      competitionBadge: "ליגת העל",
      category: "israeli-football",
      storyType: "breaking",
      primaryArticleId: "art-1",
      imageUrl: "https://example.com/1.jpg",
      independentSourceCount: 2,
      gravityScore: 300,
      isHero: true,
      pubDateTimestamp: now - 10 * 60 * 1000,
      articles: [{ id: "art-1", contentParagraphs: makeParas(10) }],
    };

    const trimmed = trimStoryForPersistence(storyBase);
    assert.equal(trimmed.articles[0].contentParagraphs.length, 6);

    const existingMap = new Map([
      [
        "cluster-diff-1",
        {
          ...trimmed,
          schemaVersion: 14,
          createdAt: "ts-existing-1",
        },
      ],
      [
        "cluster-diff-legacy",
        {
          ...storyBase,
          id: "cluster-diff-legacy",
          isHero: false,
          schemaVersion: 14,
          createdAt: "ts-existing-legacy",
          articles: [{ id: "art-2", contentParagraphs: makeParas(9) }],
        },
      ],
    ]);

    const legacyStory = { ...storyBase, id: "cluster-diff-legacy", isHero: false };
    const newStory = { ...storyBase, id: "cluster-diff-new", isHero: false };

    const plan1 = planStoryUpserts(existingMap, [storyBase, legacyStory, newStory], {
      schemaVersion: 14,
      now,
    });
    assert.equal(plan1.skippedCount, 1);
    assert.deepEqual(plan1.upserts.map((u) => u.id), ["cluster-diff-legacy", "cluster-diff-new"]);
    assert.equal(plan1.upserts[0].existingCreatedAt, "ts-existing-legacy");
    assert.equal(plan1.upserts[0].story.articles[0].contentParagraphs.length, 6);
    assert.equal(plan1.upserts[1].existingCreatedAt, null);

    // Small gravity drift (< 15) should not trigger a write; headline or >= 15 gravity drift should.
    const minorDrift = { ...storyBase, gravityScore: 308 };
    const majorDrift = { ...storyBase, gravityScore: 320 };
    const planMinor = planStoryUpserts(existingMap, [minorDrift], { schemaVersion: 14, now });
    assert.equal(planMinor.skippedCount, 1);
    assert.equal(planMinor.upserts.length, 0);

    const planMajor = planStoryUpserts(existingMap, [majorDrift], { schemaVersion: 14, now });
    assert.equal(planMajor.upserts.length, 1);
  });

  it("chunks Firestore batch writes at 20 ops with inter-chunk pacing and exponential backoff retries", async () => {
    assert.equal(
      isRetryableFirestoreError({
        code: "resource-exhausted",
        message: "8 RESOURCE_EXHAUSTED: This database has exceeded their maximum bandwidth for writes",
      }),
      true
    );
    assert.equal(isRetryableFirestoreError(new Error("Firestore batch commit timed out after 30000ms")), true);
    assert.equal(isRetryableFirestoreError({ code: "permission-denied", message: "Missing permissions" }), false);

    const ops = Array.from({ length: 45 }, (_, idx) => ({ type: "set", ref: `ref-${idx}`, data: { idx } }));
    const chunkSizes = [];
    const sleepDurations = [];
    let firstChunkAttempts = 0;

    await commitBatchOps(null, ops, 5000, {
      chunkSize: 20,
      chunkDelayMs: 350,
      retryDelaysMs: [200, 500],
      sleep: async (ms) => {
        sleepDurations.push(ms);
      },
      commitChunk: async (chunk, attempt) => {
        chunkSizes.push(`${chunk.length}@${attempt}`);
        if (chunk[0].ref === "ref-0") {
          firstChunkAttempts++;
          if (firstChunkAttempts <= 2) {
            const err = new Error("8 RESOURCE_EXHAUSTED: maximum bandwidth for writes");
            err.code = "resource-exhausted";
            throw err;
          }
        }
      },
    });

    assert.deepEqual(chunkSizes, ["20@0", "20@1", "20@2", "20@0", "5@0"]);
    assert.deepEqual(sleepDurations, [200, 500, 350, 350]);

    // Non-retryable permission errors fail fast without backoff retries
    let nonRetryAttempts = 0;
    await assert.rejects(
      () =>
        commitBatchOps(null, ops.slice(0, 5), 5000, {
          sleep: async () => {
            throw new Error("Should not sleep on non-retryable error");
          },
          commitChunk: async () => {
            nonRetryAttempts++;
            const err = new Error("Missing permissions");
            err.code = "permission-denied";
            throw err;
          },
        }),
      /Missing permissions/
    );
    assert.equal(nonRetryAttempts, 1);
  });

  it("reserves minimum core-vertical representation in 60-story pool without displacing Top-10", () => {
    const mk = (id, category, gravity) => ({ id, category, gravityScore: gravity });
    // Ranks 0-9: diverse Top-10; ranks 10-59: heavy Sunday European/Israeli football wave;
    // ranks 60-63: 4 overnight NBA clusters pushed past index 60.
    const top10 = [
      mk("t0", "uefa-tournaments", 900),
      mk("t1", "israeli-football", 890),
      mk("t2", "euroleague", 880),
      mk("t3", "uefa-tournaments", 870),
      mk("t4", "israeli-football", 860),
      mk("t5", "israeli-basketball", 850),
      mk("t6", "uefa-tournaments", 840),
      mk("t7", "israeli-football", 830),
      mk("t8", "euroleague", 820),
      mk("t9", "israeli-basketball", 810),
    ];
    const footballWave = Array.from({ length: 50 }, (_, idx) =>
      mk(
        `fb-${idx}`,
        idx % 2 === 0 ? "uefa-tournaments" : "israeli-football",
        700 - idx
      )
    );
    const nbaOverflow = [
      mk("nba-0", "nba", 500),
      mk("nba-1", "nba", 490),
      mk("nba-2", "nba", 480),
      mk("nba-3", "nba", 470),
    ];

    const ranked = [...top10, ...footballWave, ...nbaOverflow];
    const balanced = selectBalancedCuratedPool(ranked, {
      maxTotal: 60,
      requiredCategories: ["uefa-tournaments", "israeli-football", "nba", "euroleague", "israeli-basketball"],
      minPerCategory: 3,
      protectedTopN: 10,
    });

    assert.equal(balanced.length, 60);
    // Top-10 stays untouched verbatim
    assert.deepEqual(
      balanced.slice(0, 10).map((s) => s.id),
      top10.map((s) => s.id)
    );
    // Promotes 3 NBA stories into the 60-story pool while protecting euroleague/israeli-basketball (< minPerCategory)
    const nbaSelected = balanced.filter((s) => s.category === "nba").map((s) => s.id);
    assert.deepEqual(nbaSelected, ["nba-0", "nba-1", "nba-2"]);
    assert.equal(balanced.filter((s) => s.category === "euroleague").length, 2);
    assert.equal(balanced.filter((s) => s.category === "israeli-basketball").length, 2);
  });

  it("enforces 24h breaking-news TTL and catches +90s live ticker drift under publishNow parity", () => {
    const startNow = Date.UTC(2026, 11, 13, 15, 0, 0);
    assert.equal(BREAKING_NEWS_TTL_MS, 24 * 60 * 60 * 1000);

    // Outage-mode delete guard (< minFreshGuard): 16h breaking story stays, 25h breaking story deletes
    const breaking16h = {
      id: "cluster-brk-16h",
      ref: "ref-16h",
      data: {
        schemaVersion: 14,
        storyType: "breaking",
        pubDateTimestamp: startNow - 16 * 3600 * 1000,
        articles: [{ originalUrl: "https://example.com/16h" }],
      },
    };
    const breaking25h = {
      id: "cluster-brk-25h",
      ref: "ref-25h",
      data: {
        schemaVersion: 14,
        storyType: "breaking",
        pubDateTimestamp: startNow - 25 * 3600 * 1000,
        articles: [{ originalUrl: "https://example.com/25h" }],
      },
    };
    const deletes = planFirestoreSyncDeletes([breaking16h, breaking25h], [], {
      schemaVersion: 14,
      now: startNow,
      minFreshGuard: 10,
    });
    assert.deepEqual(deletes, ["ref-25h"]);

    // Live ticker boundary: 2h 29m old at startNow -> 2h 30m 30s old at publishNow (+90s)
    const tickerPubMs = startNow - (2 * 60 + 29) * 60 * 1000;
    const tickerStory = {
      id: "cluster-live-boundary",
      headline: "דקה 75: סנדרלנד נגד נוטינגהאם פורסט 1:1",
      summary: "מחצית שנייה צמודה במשחק הפרמייר ליג בין סנדרלנד לנוטינגהאם פורסט.",
      category: "uefa-tournaments",
      competitionBadge: "פרמייר ליג",
      storyType: "breaking",
      articleKind: "single_event",
      subEventType: "match_coverage",
      eventPhase: "live",
      imageUrl: "https://example.com/sunderland.jpg",
      pubDateTimestamp: tickerPubMs,
      independentSourceCount: 1,
      gravityScore: 200,
      tldrBullets: ["המשחק צמוד בדקה ה-75 בין סנדרלנד לנוטינגהאם פורסט."],
      articles: [
        {
          sourceId: "bbc",
          sourceName: "BBC Sport",
          headline: "Sunderland vs Nottingham Forest live",
          excerpt: "Minute 75 score is 1-1.",
          originalUrl: "https://bbc.co.uk/sport/football/sunderland",
        },
      ],
    };

    const atStart = quarantineStoriesBeforePublish([tickerStory], { now: startNow });
    assert.equal(atStart.accepted.length, 1);

    const publishNow = startNow + 90 * 1000;
    const atPublish = quarantineStoriesBeforePublish([tickerStory], { now: publishNow });
    assert.equal(atPublish.accepted.length, 0);
    assert.equal(atPublish.quarantined.length, 1);
  });
});
