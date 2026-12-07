/**
 * @fileoverview UI, Client Filter, Static Build RTL & TypeScript QA Suite for SportPulse.
 * Ensures zero MOCK_STORIES fallback, verifies pure client filtering (`isFreshRealStory`
 * and `filterStoriesForView`), checks `out/index.html` RTL/DOM integrity via JSDOM,
 * and asserts `npx tsc --noEmit` exits with code 0.
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { JSDOM } from "jsdom";

import {
  isFreshRealStory,
  isLiveTickerStory,
  filterStoriesForView,
  formatHeaderSyncStatus,
  formatRelativeHebrewTime,
  summarizeFeedRefresh,
  MAX_STORY_AGE_MS,
} from "../../src/lib/storyFilters.ts";
import {
  ENTITY_CATALOG,
  searchCatalogEntities,
} from "../../src/lib/entityCatalog.ts";
import {
  applyPersonalizationAndBackfill,
  DEFAULT_USER_PREFERENCES,
  getTopImplicitSuggestion,
  isRecentSpoilerCandidate,
  recordImplicitSignal,
} from "../../src/lib/personalization.ts";
import {
  decodeFirestoreRestDocument,
  decodeFirestoreRestValue,
  sortFirestoreStories,
} from "../../src/lib/firestoreRest.ts";

const ROOT_DIR = process.cwd();

describe("No MOCK_STORIES Fallback Integrity", () => {
  it("contains zero imports or references to MOCK_STORIES in src/app/page.tsx and src/lib/firestoreService.ts", () => {
    const pageSource = fs.readFileSync(path.join(ROOT_DIR, "src/app/page.tsx"), "utf8");
    const serviceSource = fs.readFileSync(
      path.join(ROOT_DIR, "src/lib/firestoreService.ts"),
      "utf8"
    );

    assert.equal(/MOCK_STORIES|mockStories/.test(pageSource), false);
    assert.equal(/MOCK_STORIES|mockStories/.test(serviceSource), false);
  });
});

describe("Client Story Freshness & View Filters (storyFilters.ts)", () => {
  const NOW = Date.UTC(2026, 10, 26, 12, 0, 0);

  const baseArticle = {
    sourceId: "one",
    sourceName: "ONE",
    sourceLang: "he",
    headline: "כותרת כתבה",
    excerpt: "תקציר קצר",
    publishedAt: "10:00",
  };

  it("rejects legacy story-* IDs, >72h stories, and 'לפני 4+ ימים' strings while accepting fresh minimal stories", () => {
    const legacyMock = {
      id: "story-1",
      headline: "כותרת ישנה",
      summary: "תקציר",
      imageUrl: "/default-story-bg.jpg",
      category: "nba",
      categoryLabel: "NBA",
      storyType: "breaking",
      updatedAt: "עודכן עכשיו",
      pubDateTimestamp: NOW - 1000,
      articles: [baseArticle],
    };
    assert.equal(isFreshRealStory(legacyMock, NOW), false);

    const expiredByTimestamp = {
      id: "cluster-abc123",
      headline: "כתבה ישנה",
      summary: "תקציר",
      imageUrl: "/default-story-bg.jpg",
      category: "nba",
      categoryLabel: "NBA",
      storyType: "story",
      updatedAt: "לפני 3 ימים",
      pubDateTimestamp: NOW - MAX_STORY_AGE_MS - 60000,
      articles: [baseArticle],
    };
    assert.equal(isFreshRealStory(expiredByTimestamp, NOW), false);

    const expiredByRelativeText = {
      id: "cluster-abc456",
      headline: "כתבה ישנה לפי טקסט",
      summary: "תקציר",
      imageUrl: "/default-story-bg.jpg",
      category: "nba",
      categoryLabel: "NBA",
      storyType: "story",
      updatedAt: "לפני 5 ימים",
      articles: [baseArticle],
    };
    assert.equal(isFreshRealStory(expiredByRelativeText, NOW), false);

    // Optional fields (`tldrBullets`, `entityKeys`, `isPaywalled`) intentionally omitted
    const freshMinimalStory = {
      id: "cluster-fresh999",
      headline: "דני אבדיה קלע 24 נקודות",
      summary: "פורטלנד ניצחה במשחק חוץ צמוד.",
      imageUrl: "/default-story-bg.jpg",
      category: "nba",
      categoryLabel: "NBA",
      storyType: "breaking",
      updatedAt: "לפני 20 דק׳",
      pubDateTimestamp: NOW - 20 * 60 * 1000,
      articles: [baseArticle],
    };
    assert.equal(isFreshRealStory(freshMinimalStory, NOW), true);

    // Live match tickers expire on client after 2.5h even if cron was throttled,
    // while regular breaking news stays fresh for >2.5h.
    const liveArsenal1h = {
      id: "cluster-live-1h",
      headline: "דקה 6: ארסנל - מנ. סיטי 0:0",
      summary: "תיאור משחק חי",
      imageUrl: "/default-story-bg.jpg",
      category: "uefa-tournaments",
      categoryLabel: "כדורגל אירופי ועולמי",
      storyType: "breaking",
      eventPhase: "live",
      updatedAt: "לפני 10 דק׳",
      pubDateTimestamp: NOW - 1 * 3600 * 1000,
      articles: [baseArticle],
    };
    assert.equal(isFreshRealStory(liveArsenal1h, NOW), true);

    const liveArsenal4h = {
      ...liveArsenal1h,
      id: "cluster-live-4h",
      pubDateTimestamp: NOW - 4 * 3600 * 1000,
    };
    assert.equal(isFreshRealStory(liveArsenal4h, NOW), false);

    // Colon-prefixed Hebrew live tickers without explicit eventPhase must also expire cleanly
    const legacyLiveColon = {
      ...freshMinimalStory,
      id: "cluster-live-colon-4h",
      headline: "חי: ארסנל - מנ. סיטי 0:0",
      pubDateTimestamp: NOW - 4 * 3600 * 1000,
    };
    assert.equal(isLiveTickerStory({ headline: "חי: ארסנל - מנ. סיטי 0:0" }), true);
    assert.equal(isLiveTickerStory({ headline: "חיפה ניצחה 0:2" }), false);
    assert.equal(isFreshRealStory(legacyLiveColon, NOW), false);

    const regularBreaking4h = {
      ...freshMinimalStory,
      id: "cluster-breaking-4h",
      pubDateTimestamp: NOW - 4 * 3600 * 1000,
    };
    assert.equal(isFreshRealStory(regularBreaking4h, NOW), true);

    assert.equal(formatRelativeHebrewTime(NOW - 10 * 60 * 1000, "לפני דקה", NOW), "לפני 10 דק׳");
    assert.equal(formatRelativeHebrewTime(NOW - 4 * 3600 * 1000, "לפני 10 דק׳", NOW), "לפני 4 שע׳");
  });

  it("filters accurately across breaking, stories, saved tabs and category chips", () => {
    const stories = [
      {
        id: "cluster-1",
        headline: "טוטנהאם מתכוננת לדרבי",
        summary: "עדכון מהאימון",
        imageUrl: "/default-story-bg.jpg",
        category: "tottenham",
        categoryLabel: "טוטנהאם",
        storyType: "breaking",
        updatedAt: "עודכן עכשיו",
        pubDateTimestamp: NOW - 10 * 60 * 1000,
        articles: [baseArticle],
      },
      {
        id: "cluster-2",
        headline: "פרופיל עומק על דני אבדיה",
        summary: "כתבת מגזין",
        imageUrl: "/default-story-bg.jpg",
        category: "nba",
        categoryLabel: "NBA",
        storyType: "story",
        updatedAt: "לפני 2 שע׳",
        pubDateTimestamp: NOW - 2 * 3600 * 1000,
        articles: [baseArticle],
      },
      {
        id: "cluster-3",
        headline: "מכבי חיפה מנצחת בסמי עופר",
        summary: "ליגת העל",
        imageUrl: "/default-story-bg.jpg",
        category: "israeli-football",
        categoryLabel: "ליגת העל ונבחרת",
        storyType: "breaking",
        updatedAt: "לפני שעה",
        pubDateTimestamp: NOW - 3600 * 1000,
        articles: [baseArticle],
      },
    ];

    assert.deepEqual(
      filterStoriesForView(stories, "breaking", "all", []).map((s) => s.id),
      ["cluster-1", "cluster-3"]
    );
    assert.deepEqual(
      filterStoriesForView(stories, "stories", "all", []).map((s) => s.id),
      ["cluster-2"]
    );
    assert.deepEqual(
      filterStoriesForView(stories, "saved", "all", ["cluster-2", "cluster-3"]).map((s) => s.id),
      ["cluster-2", "cluster-3"]
    );
    assert.deepEqual(
      filterStoriesForView(stories, "breaking", "tottenham", []).map((s) => s.id),
      ["cluster-1"]
    );
    assert.deepEqual(
      filterStoriesForView(stories, "saved", "nba", ["cluster-2", "cluster-3"]).map((s) => s.id),
      ["cluster-2"]
    );
  });
});

describe("Static Build RTL & Root DOM Verification (out/index.html)", () => {
  it("renders valid Hebrew RTL HTML and SportPulse root structure in out/index.html", () => {
    const outHtmlPath = path.join(ROOT_DIR, "out/index.html");
    assert.equal(fs.existsSync(outHtmlPath), true, "Expected out/index.html from static build");

    const html = fs.readFileSync(outHtmlPath, "utf8");
    const dom = new JSDOM(html);
    const { document } = dom.window;

    const htmlEl = document.documentElement;
    assert.equal(htmlEl.getAttribute("dir"), "rtl");
    assert.equal(htmlEl.getAttribute("lang"), "he");

    const mainEl = document.querySelector("main");
    assert.ok(mainEl, "Expected <main> root feed container");

    const headerTitle = document.querySelector("header h1");
    assert.ok(headerTitle && headerTitle.textContent?.includes("SportPulse"));

    const navEl = document.querySelector("nav");
    assert.ok(navEl, "Expected bottom navigation <nav> element");
    assert.equal(navEl.textContent?.includes("כל הפיד"), false);
    assert.ok(navEl.textContent?.includes("מבזקים"));
    assert.ok(navEl.textContent?.includes("כתבות עומק"));
    assert.ok(navEl.textContent?.includes("שמורים"));
  });
});

describe("TypeScript Compilation Check", () => {
  it("passes npx tsc --noEmit with exit code 0", () => {
    const tscBin = path.join(ROOT_DIR, "node_modules/.bin/tsc");
    execFileSync(tscBin, ["--noEmit"], {
      cwd: ROOT_DIR,
      stdio: "pipe",
    });
  });
});

describe("Hero Image Top-Bias Framing (No Head Cropping)", () => {
  it("applies object-top to hero <img> elements in StoryCard.tsx and StoryDetailModal.tsx", () => {
    const cardSource = fs.readFileSync(path.join(ROOT_DIR, "src/components/StoryCard.tsx"), "utf8");
    const modalSource = fs.readFileSync(
      path.join(ROOT_DIR, "src/components/StoryDetailModal.tsx"),
      "utf8"
    );

    assert.ok(cardSource.includes("object-cover object-top"));
    assert.ok(modalSource.includes("object-cover object-top"));
  });
});

describe("Instant CDN Startup & Non-Blocking Error Guards", () => {
  it("hydrates from /feeds/all.json CDN with v14 cache, breaking default view, dynamic timestamps, and error guards", () => {
    const pageSource = fs.readFileSync(path.join(ROOT_DIR, "src/app/page.tsx"), "utf8");
    const serviceSource = fs.readFileSync(
      path.join(ROOT_DIR, "src/lib/firestoreService.ts"),
      "utf8"
    );
    const cardSource = fs.readFileSync(path.join(ROOT_DIR, "src/components/StoryCard.tsx"), "utf8");

    assert.ok(pageSource.includes("getStoriesFromCdnFeed"));
    assert.ok(pageSource.includes("receivedNonEmptyRealtimeSync"));
    assert.ok(pageSource.includes("sportpulse_cached_stories_v14"));
    assert.ok(pageSource.includes('useState<FeedTab>("breaking")'));
    assert.equal(pageSource.includes("הכל כולל מבזקים"), false);
    assert.ok(pageSource.includes("INITIAL_LOAD_TIMEOUT_MS"));
    assert.ok(cardSource.includes("formatRelativeHebrewTime("));
    assert.ok(serviceSource.includes("export async function getStoriesFromCdnFeed"));
    assert.ok(serviceSource.includes("export async function refreshStoriesFromServer"));
    assert.ok(serviceSource.includes("getDocsFromServer"));
    assert.ok(pageSource.includes("refreshStoriesFromServer"));
    assert.ok(pageSource.includes('role="status"'));
    assert.ok(serviceSource.includes("onError?.(error)"));
    // WHY: `/public/feeds/*.json` is gitignored on clean CI checkouts, while local pre-deploy builds strictly require `out/feeds/all.json`.
    if (!process.env.CI) {
      assert.equal(
        fs.existsSync(path.join(ROOT_DIR, "out/feeds/all.json")),
        true,
        "Expected out/feeds/all.json in static build output"
      );
    }
  });
});

describe("Phase 1 Onboarding Catalog, Personalization, Implicit Learning & Dual-Theme UI", () => {
  const NOW = Date.UTC(2026, 10, 28, 12, 0, 0);

  it("searches normalized entity catalog by Hebrew and English aliases", () => {
    assert.ok(searchCatalogEntities("בארסה").some((e) => e.id === "barcelona"));
    assert.ok(searchCatalogEntities("ספרס").some((e) => e.id === "spurs_nba" || e.id === "tottenham"));
    assert.ok(searchCatalogEntities("אבדיה").some((e) => e.id === "deni_avdija"));
  });

  it("handles skipped onboarding (agnostic), single-club Smart Backfill, Watchlist keywords, and Noise Filter", () => {
    const sampleStories = [
      {
        id: "cluster-arsenal-1",
        headline: "ארסנל ניצחה את ליברפול 1:2",
        summary: "ניצחון חשוב לתותחנים",
        imageUrl: "/default-story-bg.jpg",
        category: "uefa-tournaments",
        categoryLabel: "כדורגל אירופי ועולמי",
        entityKeys: ["football:men:arsenal", "football:men:liverpool"],
        storyType: "breaking",
        independentSourceCount: 3,
        updatedAt: "לפני 10 דק׳",
        pubDateTimestamp: NOW - 2 * 3600 * 1000,
        articles: [{ sourceId: "bbc", sourceName: "BBC Sport", sourceLang: "en", headline: "Arsenal", excerpt: "", publishedAt: "10:00" }],
      },
      {
        id: "cluster-single-breaking",
        headline: "מבזק קצר על הפועל באר שבע",
        summary: "אימון בוקר רגיל",
        imageUrl: "/default-story-bg.jpg",
        category: "israeli-football",
        categoryLabel: "ליגת העל ונבחרת",
        entityKeys: ["football:men:hapoel_bs"],
        storyType: "breaking",
        independentSourceCount: 1,
        updatedAt: "לפני 1 שע׳",
        pubDateTimestamp: NOW - 3 * 3600 * 1000,
        articles: [{ sourceId: "one", sourceName: "ONE", sourceLang: "he", headline: "BS", excerpt: "", publishedAt: "09:00" }],
      },
      {
        id: "cluster-oscar-story",
        headline: "ראיון עומק עם אוסקר גלוך",
        summary: "הכוכב הישראלי מסכם עונה באירופה",
        imageUrl: "/default-story-bg.jpg",
        category: "uefa-tournaments",
        categoryLabel: "כדורגל אירופי ועולמי",
        entityKeys: [],
        storyType: "story",
        independentSourceCount: 1,
        updatedAt: "אתמול",
        pubDateTimestamp: NOW - 24 * 3600 * 1000,
        articles: [{ sourceId: "sport5", sourceName: "ספורט 5", sourceLang: "he", headline: "Gloukh", excerpt: "", publishedAt: "12:00" }],
      },
    ];

    // 1. Skipped onboarding -> agnostic default feed (no Smart Backfill split)
    const agnostic = applyPersonalizationAndBackfill(
      sampleStories,
      { ...DEFAULT_USER_PREFERENCES, onboardingCompleted: true },
      ENTITY_CATALOG,
      NOW
    );
    assert.equal(agnostic.isPersonalized, false);
    assert.equal(agnostic.primaryStories.length, 3);
    assert.equal(agnostic.backfillStories.length, 0);

    // 2. Single followed club -> primary + Smart Backfill
    const arsenalOnly = applyPersonalizationAndBackfill(
      sampleStories,
      { ...DEFAULT_USER_PREFERENCES, onboardingCompleted: true, followedIds: ["arsenal"] },
      ENTITY_CATALOG,
      NOW
    );
    assert.equal(arsenalOnly.isPersonalized, true);
    assert.deepEqual(arsenalOnly.primaryStories.map((s) => s.id), ["cluster-arsenal-1"]);
    assert.equal(arsenalOnly.backfillStories.length, 2);

    // 3. Free-text Watchlist keyword matching
    const watchlistMatch = applyPersonalizationAndBackfill(
      sampleStories,
      { ...DEFAULT_USER_PREFERENCES, onboardingCompleted: true, watchlistKeywords: ["אוסקר גלוך"] },
      ENTITY_CATALOG,
      NOW
    );
    assert.deepEqual(watchlistMatch.primaryStories.map((s) => s.id), ["cluster-oscar-story"]);

    // 4. Noise Filter ("verified_or_deep") keeps >=2 sources or story features and drops 1-source breaking
    const denoised = applyPersonalizationAndBackfill(
      sampleStories,
      { ...DEFAULT_USER_PREFERENCES, onboardingCompleted: true, noiseFilter: "verified_or_deep" },
      ENTITY_CATALOG,
      NOW
    );
    assert.deepEqual(
      denoised.primaryStories.map((s) => s.id),
      ["cluster-arsenal-1", "cluster-oscar-story"]
    );
  });

  it("accumulates implicit signals, surfaces suggestion at >=6 points, and snoozes dismissed items for 30 days", () => {
    let scores = {};
    scores = recordImplicitSignal(scores, "arsenal", "ארסנל", 2, NOW - 3600 * 1000);
    scores = recordImplicitSignal(scores, "arsenal", "ארסנל", 2, NOW - 1800 * 1000);

    let prefs = { ...DEFAULT_USER_PREFERENCES, implicitScores: scores };
    assert.equal(getTopImplicitSuggestion(prefs, NOW), null);

    scores = recordImplicitSignal(scores, "arsenal", "ארסנל", 2.5, NOW);
    prefs = { ...DEFAULT_USER_PREFERENCES, implicitScores: scores };
    const sug = getTopImplicitSuggestion(prefs, NOW);
    assert.equal(sug?.id, "arsenal");
    assert.ok((sug?.score || 0) >= 6);

    // Dismissing snoozes for 30 days
    prefs = { ...prefs, dismissedSuggestions: { arsenal: NOW - 5 * 24 * 3600 * 1000 } };
    assert.equal(getTopImplicitSuggestion(prefs, NOW), null);

    // Re-surfaces only after >30 days if score stays high, or skips once followed
    prefs = { ...prefs, dismissedSuggestions: {}, followedIds: ["arsenal"] };
    assert.equal(getTopImplicitSuggestion(prefs, NOW), null);
  });

  it("flags recent (<12h) scoreline stories for Spoiler Shield while ignoring >12h stories", () => {
    assert.equal(
      isRecentSpoilerCandidate(
        {
          id: "cluster-recent-win",
          headline: "פורטלנד ניצחה את הספרס 111:116",
          summary: "דני אבדיה קלע 33 נקודות",
          imageUrl: "/default-story-bg.jpg",
          category: "nba",
          categoryLabel: "NBA",
          storyType: "breaking",
          updatedAt: "עודכן עכשיו",
          pubDateTimestamp: NOW - 2 * 3600 * 1000,
          articles: [],
        },
        NOW
      ),
      true
    );
    assert.equal(
      isRecentSpoilerCandidate(
        {
          id: "cluster-old-win",
          headline: "פורטלנד ניצחה את הספרס 111:116",
          summary: "דני אבדיה קלע 33 נקודות",
          imageUrl: "/default-story-bg.jpg",
          category: "nba",
          categoryLabel: "NBA",
          storyType: "story",
          updatedAt: "אתמול",
          pubDateTimestamp: NOW - 20 * 3600 * 1000,
          articles: [],
        },
        NOW
      ),
      false
    );
  });

  it("contains required Phase 1 Dual-Theme, Onboarding iOS Safe Layout, TL;DR, Zero Tier-1, and Report UI contracts", () => {
    const onboardingSrc = fs.readFileSync(
      path.join(ROOT_DIR, "src/components/OnboardingOverlay.tsx"),
      "utf8"
    );
    const headerSrc = fs.readFileSync(path.join(ROOT_DIR, "src/components/Header.tsx"), "utf8");
    const cardSrc = fs.readFileSync(path.join(ROOT_DIR, "src/components/StoryCard.tsx"), "utf8");
    const modalSrc = fs.readFileSync(
      path.join(ROOT_DIR, "src/components/StoryDetailModal.tsx"),
      "utf8"
    );

    assert.ok(onboardingSrc.includes("דלג"));
    assert.ok(onboardingSrc.includes("מעקב חופשי"));
    assert.ok(onboardingSrc.includes("h-[100dvh]"));
    assert.ok(onboardingSrc.includes("safe-area-inset-top"));
    assert.ok(onboardingSrc.includes("safe-area-inset-bottom"));
    assert.equal(onboardingSrc.includes("fixed bottom-0"), false);
    assert.equal(cardSrc.includes("Tier 1"), false);
    assert.ok(cardSrc.includes("סיקור בינלאומי מאת"));
    assert.equal(modalSrc.includes("Tier 1"), false);
    assert.ok(headerSrc.includes("החלף מצב תצוגה"));
    assert.ok(headerSrc.includes("aria-busy={isRefreshing}"));
    assert.ok(modalSrc.includes("השורה התחתונה (TL;DR)"));
    assert.ok(modalSrc.includes("דווח על טעות באיחוד/תגית"));
  });

  it("summarizes manual refresh outcomes accurately across new, updated, unchanged, and offline states", () => {
    const tCheck = new Date(2026, 11, 1, 13, 5, 0).getTime();
    const baseStory = {
      id: "cluster-ref-1",
      headline: "טוטנהאם מתכוננת למשחק הליגה",
      summary: "תקציר",
      imageUrl: "/default-story-bg.jpg",
      category: "tottenham",
      categoryLabel: "טוטנהאם",
      storyType: "breaking",
      updatedAt: "לפני 10 דק׳",
      pubDateTimestamp: tCheck - 600_000,
      articles: [{ id: "a1", sourceId: "bbc" }],
    };

    const oneNew = summarizeFeedRefresh(
      [baseStory],
      [baseStory, { ...baseStory, id: "cluster-ref-2", headline: "חדשה שנייה" }],
      true,
      tCheck
    );
    assert.equal(oneNew.tone, "success");
    assert.equal(oneNew.newCount, 1);
    assert.equal(oneNew.message, "נוספה כתבה חדשה אחת · עודכן ב־13:05");

    const twoNew = summarizeFeedRefresh(
      [baseStory],
      [
        baseStory,
        { ...baseStory, id: "cluster-ref-2" },
        { ...baseStory, id: "cluster-ref-3" },
      ],
      true,
      tCheck
    );
    assert.equal(twoNew.tone, "success");
    assert.equal(twoNew.newCount, 2);
    assert.equal(twoNew.message, "נוספו 2 כתבות חדשות · עודכן ב־13:05");

    const updatedOnly = summarizeFeedRefresh(
      [baseStory],
      [{ ...baseStory, articles: [{ id: "a1" }, { id: "a2" }] }],
      true,
      tCheck
    );
    assert.equal(updatedOnly.tone, "success");
    assert.equal(updatedOnly.updatedCount, 1);
    assert.equal(updatedOnly.message, "עודכנה כתבה אחת · נבדק ב־13:05");

    const unchanged = summarizeFeedRefresh([baseStory], [baseStory], true, tCheck);
    assert.equal(unchanged.tone, "neutral");
    assert.equal(unchanged.message, "הפיד כבר מעודכן · נבדק ב־13:05");

    const offline = summarizeFeedRefresh([baseStory], [], false, tCheck);
    assert.equal(offline.tone, "error");
    assert.ok(offline.message.includes("לא ניתן להתחבר לשרת כרגע"));

    const staleBackend = summarizeFeedRefresh(
      [baseStory],
      [baseStory],
      true,
      tCheck,
      tCheck - 3 * 3600 * 1000
    );
    assert.equal(staleBackend.tone, "neutral");
    assert.ok(staleBackend.message.includes("אין סריקה חדשה עדיין"));
    assert.ok(staleBackend.message.includes("לפני 3 שע׳"));

    const headerStale = formatHeaderSyncStatus({
      engineSyncedAt: tCheck - 3 * 3600 * 1000,
      newestStoryTs: tCheck - 3 * 3600 * 1000,
      lastCheckedAt: tCheck,
      nowTs: tCheck,
      isRefreshing: false,
    });
    assert.equal(headerStale.isStale, true);
    assert.equal(headerStale.text, "עודכן לפני 3 שע׳");

    const headerFresh = formatHeaderSyncStatus({
      engineSyncedAt: tCheck - 10 * 60 * 1000,
      newestStoryTs: tCheck - 10 * 60 * 1000,
      lastCheckedAt: tCheck,
      nowTs: tCheck,
      isRefreshing: false,
    });
    assert.equal(headerFresh.isStale, false);
    assert.equal(headerFresh.text, "נבדק עכשיו · מסונכרן");
  });

  it("decodes Firestore REST v1 Story documents and sorts stories by hero/gravity/recency", () => {
    assert.equal(decodeFirestoreRestValue({ stringValue: "שלום" }), "שלום");
    assert.equal(decodeFirestoreRestValue({ integerValue: "1796625930062" }), 1796625930062);
    assert.equal(decodeFirestoreRestValue({ doubleValue: 412.5 }), 412.5);
    assert.equal(decodeFirestoreRestValue({ booleanValue: true }), true);
    assert.equal(decodeFirestoreRestValue({ nullValue: null }), null);

    const decoded = decodeFirestoreRestDocument({
      name: "projects/sports-news-pulse-2026/databases/(default)/documents/stories/cluster-abc123",
      fields: {
        headline: { stringValue: "מכבי תל אביב ניצחה בדרבי" },
        gravityScore: { integerValue: "420" },
        isHero: { booleanValue: true },
        pubDateTimestamp: { integerValue: "1796625000000" },
        tldrBullets: {
          arrayValue: {
            values: [{ stringValue: "נקודה ראשונה" }, { stringValue: "נקודה שנייה" }],
          },
        },
        articles: {
          arrayValue: {
            values: [
              {
                mapValue: {
                  fields: {
                    id: { stringValue: "art-1" },
                    sourceName: { stringValue: "Ynet ספורט" },
                    wordCount: { integerValue: "210" },
                  },
                },
              },
            ],
          },
        },
      },
    });

    assert.equal(decoded?.id, "cluster-abc123");
    assert.equal(decoded?.data.headline, "מכבי תל אביב ניצחה בדרבי");
    assert.equal(decoded?.data.gravityScore, 420);
    assert.equal(decoded?.data.isHero, true);
    assert.deepEqual(decoded?.data.tldrBullets, ["נקודה ראשונה", "נקודה שנייה"]);
    assert.equal(decoded?.data.articles[0].sourceName, "Ynet ספורט");
    assert.equal(decoded?.data.articles[0].wordCount, 210);
    assert.equal(decodeFirestoreRestDocument(null), null);
    assert.equal(decodeFirestoreRestDocument({ fields: {} }), null);

    const input = [
      { id: "c", isHero: false, gravityScore: 300, pubDateTimestamp: 1000 },
      { id: "a", isHero: false, gravityScore: 450, pubDateTimestamp: 500 },
      { id: "hero", isHero: true, gravityScore: 200, pubDateTimestamp: 100 },
      { id: "b", isHero: false, gravityScore: 450, pubDateTimestamp: 900 },
    ];
    const sorted = sortFirestoreStories(input);
    assert.deepEqual(
      sorted.map((s) => s.id),
      ["hero", "b", "a", "c"]
    );
    // Input array stays untouched
    assert.equal(input[0].id, "c");
  });
});
