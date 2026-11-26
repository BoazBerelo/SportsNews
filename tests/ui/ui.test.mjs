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
  filterStoriesForView,
  MAX_STORY_AGE_MS,
} from "../../src/lib/storyFilters.ts";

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
  });

  it("filters accurately across feed, breaking, stories, saved tabs and category chips", () => {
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

    assert.equal(filterStoriesForView(stories, "feed", "all", []).length, 3);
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
      filterStoriesForView(stories, "feed", "tottenham", []).map((s) => s.id),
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
    assert.ok(navEl.textContent?.includes("כל הפיד"));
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
  it("hydrates from /feeds/all.json CDN with v9 cache and timeout/error loading guards", () => {
    const pageSource = fs.readFileSync(path.join(ROOT_DIR, "src/app/page.tsx"), "utf8");
    const serviceSource = fs.readFileSync(
      path.join(ROOT_DIR, "src/lib/firestoreService.ts"),
      "utf8"
    );

    assert.ok(pageSource.includes("getStoriesFromCdnFeed"));
    assert.ok(pageSource.includes("sportpulse_cached_stories_v9"));
    assert.ok(pageSource.includes("INITIAL_LOAD_TIMEOUT_MS"));
    assert.ok(serviceSource.includes("export async function getStoriesFromCdnFeed"));
    assert.ok(serviceSource.includes("onError?.(error)"));
    assert.equal(
      fs.existsSync(path.join(ROOT_DIR, "out/feeds/all.json")),
      true,
      "Expected out/feeds/all.json in static build output"
    );
  });
});
